//! Pluggable CAPTCHA solver provider.
//!
//! Out-of-engine bot-detection challenges (reCAPTCHA, Turnstile,
//! DataDome, Kasada, Akamai Bot Manager) fail closed by design: even
//! a perfect headless browser can't pass them without either a human
//! or a third-party solving service. The engine itself stays
//! deterministic — it surfaces a `page.challengeHandoff` payload —
//! and the [`CaptchaProvider`] trait lets a downstream embed decide
//! what happens next.
//!
//! Three real implementations live in user code:
//!
//! - `ManualProvider` (the default): does nothing, returns a payload
//!   that tells the agent to call `page.challengeHandoff` and wait
//!   for a human.
//! - A 2captcha / Anti-Captcha / CapMonster shim: forwards the
//!   challenge metadata to the third-party API and surfaces the
//!   returned token through the handoff payload.
//! - A pre-warmed cookie-jar provider: looks up a session that
//!   already cleared the challenge and replays the cookies so the
//!   next navigation skips the interstitial.
//!
//! The registry lives behind a `OnceLock`, so a process can register
//! exactly one provider for the life of the runtime. `register` is
//! idempotent: subsequent calls return `Err` so a misconfigured
//! environment can be surfaced rather than silently swapped.

use std::sync::{Arc, OnceLock};

use serde::{Deserialize, Serialize};

/// Metadata an embed needs to drive a solver: what challenge the
/// engine detected, where the page lives, and (when available) the
/// site-key the vendor expects in the solve payload.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptchaRequest {
    /// Stable session identifier so the embed can correlate solves
    /// with the steer session that triggered them.
    pub session_id: String,
    /// Page URL the challenge interstitial is hosted on.
    pub page_url: String,
    /// Vendor classification ("recaptcha-v2", "recaptcha-v3",
    /// "turnstile", "datadome", "kasada", "hcaptcha", "unknown").
    pub vendor: String,
    /// Site-key extracted from the interstitial DOM, when the vendor
    /// surfaces one. Required for reCAPTCHA / hCaptcha / Turnstile.
    pub site_key: Option<String>,
    /// Optional action verb for reCAPTCHA v3 / Turnstile invisible
    /// modes.
    pub action: Option<String>,
    /// User agent the engine is presenting. Several solvers refuse
    /// requests whose UA doesn't match the captured token.
    pub user_agent: Option<String>,
    /// IP address of the upstream client when known. Some solvers
    /// pin tokens to the originating IP.
    pub client_ip: Option<String>,
}

/// Outcome of a solve attempt. A successful solve provides the token
/// the page expects; an unsupported challenge (e.g. Akamai's
/// device-fingerprint replay) returns `Unsupported`; a transient
/// failure (rate limit, timeout) returns `Failed`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "status")]
pub enum CaptchaSolution {
    /// Provider returned a solved token ready to be replayed.
    Solved {
        token: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        token_kind: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cookies: Option<Vec<CookieToReplay>>,
    },
    /// Provider received the request but the vendor isn't supported.
    Unsupported { reason: String },
    /// Provider attempted the solve but failed transiently.
    Failed { reason: String },
    /// Provider has nothing for us yet; agent should call
    /// `page.challengeHandoff` and present the page to a human.
    HumanRequired,
}

/// Cookie hint a provider can return alongside (or instead of) a
/// token. Pre-warmed-jar providers use this to replay an
/// already-cleared session.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CookieToReplay {
    pub name: String,
    pub value: String,
    pub domain: String,
    pub path: Option<String>,
    pub secure: Option<bool>,
    pub http_only: Option<bool>,
    pub same_site: Option<String>,
}

/// Implementors plug into the engine's challenge pipeline. Methods
/// are sync because the solver registry is global; impls that need
/// to do network work should drive their own runtime.
pub trait CaptchaProvider: Send + Sync {
    /// Stable identifier for diagnostics and the handoff payload.
    fn id(&self) -> &str;

    /// Human-readable name for the agent-facing handoff diagnostics.
    fn display_name(&self) -> &str {
        self.id()
    }

    /// Attempt to solve a challenge. Implementations that depend on
    /// external network should be careful to respect their own
    /// timeouts so the engine's settle loop isn't blocked.
    fn solve(&self, request: CaptchaRequest) -> CaptchaSolution;
}

/// Default implementation that always defers to a human. Used when
/// no provider is registered or when the embed wants the historical
/// behavior.
#[derive(Debug, Default)]
pub struct ManualProvider;

impl ManualProvider {
    pub fn new() -> Self {
        Self
    }
}

impl CaptchaProvider for ManualProvider {
    fn id(&self) -> &str {
        "manual"
    }

    fn display_name(&self) -> &str {
        "manual handoff (default)"
    }

    fn solve(&self, _request: CaptchaRequest) -> CaptchaSolution {
        CaptchaSolution::HumanRequired
    }
}

static REGISTERED_PROVIDER: OnceLock<Arc<dyn CaptchaProvider>> = OnceLock::new();

/// Register a process-wide CAPTCHA provider. Idempotent: the second
/// call returns `Err` so misconfigurations don't silently swap
/// providers mid-process.
pub fn register_provider(provider: Arc<dyn CaptchaProvider>) -> Result<(), &'static str> {
    REGISTERED_PROVIDER
        .set(provider)
        .map_err(|_| "captcha provider already registered for this process")
}

/// Read the currently registered provider, falling back to the
/// manual handoff default. Cheap (atomic load + Arc clone).
pub fn provider() -> Arc<dyn CaptchaProvider> {
    if let Some(provider) = REGISTERED_PROVIDER.get() {
        return provider.clone();
    }
    static DEFAULT_PROVIDER: OnceLock<Arc<dyn CaptchaProvider>> = OnceLock::new();
    DEFAULT_PROVIDER
        .get_or_init(|| Arc::new(ManualProvider::new()) as Arc<dyn CaptchaProvider>)
        .clone()
}

/// Configuration parsed from the `STEER_CAPTCHA_PROVIDER` environment
/// variable. The format is `kind` (no parameters) or `kind:value`
/// where `value` is provider-specific (typically an API key). The
/// crate itself only knows about `"manual"`; downstream embeds match
/// other `kind` strings and call [`register_provider`] before the
/// engine boots.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CaptchaProviderConfig {
    pub kind: String,
    pub value: Option<String>,
}

impl CaptchaProviderConfig {
    /// Parse the `STEER_CAPTCHA_PROVIDER` env var format.
    pub fn parse(raw: &str) -> Option<Self> {
        let raw = raw.trim();
        if raw.is_empty() {
            return None;
        }
        match raw.split_once(':') {
            Some((kind, value)) => Some(Self {
                kind: kind.trim().to_ascii_lowercase(),
                value: Some(value.trim().to_string()),
            }),
            None => Some(Self {
                kind: raw.to_ascii_lowercase(),
                value: None,
            }),
        }
    }

    pub fn from_env() -> Option<Self> {
        std::env::var("STEER_CAPTCHA_PROVIDER")
            .ok()
            .and_then(|value| Self::parse(&value))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_bare_kind() {
        let cfg = CaptchaProviderConfig::parse("twocaptcha").unwrap();
        assert_eq!(cfg.kind, "twocaptcha");
        assert!(cfg.value.is_none());
    }

    #[test]
    fn parses_kind_with_value() {
        let cfg = CaptchaProviderConfig::parse("twocaptcha:abc123").unwrap();
        assert_eq!(cfg.kind, "twocaptcha");
        assert_eq!(cfg.value.as_deref(), Some("abc123"));
    }

    #[test]
    fn empty_input_returns_none() {
        assert!(CaptchaProviderConfig::parse("").is_none());
        assert!(CaptchaProviderConfig::parse("   ").is_none());
    }

    #[test]
    fn default_provider_is_manual() {
        let provider = provider();
        assert_eq!(provider.id(), "manual");
        match provider.solve(CaptchaRequest::default()) {
            CaptchaSolution::HumanRequired => {}
            other => panic!("expected HumanRequired, got {other:?}"),
        }
    }
}
