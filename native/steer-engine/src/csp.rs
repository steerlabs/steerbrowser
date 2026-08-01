//! Content-Security-Policy enforcement.
//!
//! Extracted from `steer-engine/src/lib.rs` so the policy-evaluation
//! surface — script-src origin matching, nonce / hash matching,
//! response-header & `<meta>` collection, module-loader policy
//! translation — lives in one auditable module.
//!
//! All functions here are pure data transforms; the engine only
//! invokes them while collecting page scripts and during fetch
//! gating, so they have no I/O dependency and can be unit-tested
//! in isolation.

use std::collections::BTreeMap;

use reqwest::Url;
use steer_dom::DocumentArena;

use crate::serialized_origin;

/// Extract every `Content-Security-Policy` response-header value the
/// network log captured for the host document. CSP headers can be
/// repeated across multiple response headers, and each header value
/// can itself carry multiple policies separated by commas — the spec
/// treats each as an independent policy that must be satisfied.
pub(crate) fn csp_policies_from_response_headers(
    headers: &BTreeMap<String, Vec<String>>,
) -> Vec<String> {
    headers
        .iter()
        .filter(|(name, _)| name.eq_ignore_ascii_case("content-security-policy"))
        .flat_map(|(_, values)| values.iter())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .collect()
}

/// Pull `Content-Security-Policy` policies out of `<meta http-equiv>`
/// tags. Sites that can't (or won't) set the response header use
/// `<meta http-equiv="content-security-policy" content="...">` to
/// declare policy from inside the document; the spec requires us to
/// honour those identically to header-sourced policies.
pub(crate) fn csp_policies_from_meta_elements(document: &DocumentArena) -> Vec<String> {
    document
        .query_selector_all(document.document(), "meta[http-equiv][content]")
        .into_iter()
        .filter(|node| {
            document
                .get_attribute(*node, "http-equiv")
                .is_some_and(|value| value.eq_ignore_ascii_case("content-security-policy"))
        })
        .filter_map(|node| document.get_attribute(node, "content"))
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .collect()
}

/// Translate the engine's CSP policy strings into the
/// [`CspModulePolicy`](steer_js::module_loader::CspModulePolicy) the
/// module loader applies on every dynamic-import fetch. Without this
/// translation, the module loader has no opinion on origins, while
/// `<script src>` is gated; that asymmetry would let a dynamic-import
/// fan out to arbitrary cross-origin code on a page whose author
/// intended `script-src 'self'`.
pub(crate) fn build_module_csp_policy(
    policies: &[String],
    bypass: bool,
    page_url: Option<&str>,
) -> steer_js::module_loader::CspModulePolicy {
    use steer_js::module_loader::{parse_csp_hashes, CspDigestKind, CspModulePolicy};

    let mut module_policy = CspModulePolicy::default();
    if bypass || policies.is_empty() {
        module_policy.enforced = false;
        return module_policy;
    }
    module_policy.enforced = true;
    module_policy.page_origin = page_url
        .and_then(|url| Url::parse(url).ok())
        .and_then(|parsed| {
            parsed.host_str().map(|host| {
                let scheme = parsed.scheme();
                let port = parsed
                    .port_or_known_default()
                    .map(|p| format!(":{p}"))
                    .unwrap_or_default();
                format!("{scheme}://{host}{port}")
            })
        });

    for policy in policies {
        for directive in policy.split(';') {
            let trimmed = directive.trim();
            if trimmed.is_empty() {
                continue;
            }
            let mut parts = trimmed.split_ascii_whitespace();
            let Some(name) = parts.next() else {
                continue;
            };
            let name_lower = name.to_ascii_lowercase();
            let sources: Vec<String> = parts.map(str::to_string).collect();
            let hashes: Vec<(CspDigestKind, String)> = parse_csp_hashes(&sources.join(" "));
            match name_lower.as_str() {
                "script-src" => {
                    module_policy.script_src.extend(sources.iter().cloned());
                    module_policy.allowed_hashes.extend(hashes.iter().cloned());
                }
                "script-src-elem" => {
                    module_policy
                        .script_src_elem
                        .extend(sources.iter().cloned());
                    module_policy.allowed_hashes.extend(hashes.iter().cloned());
                }
                "default-src" => {
                    module_policy.default_src.extend(sources.iter().cloned());
                }
                _ => {}
            }
        }
    }
    module_policy
}

pub(crate) fn csp_allows_inline_script(
    policies: &[String],
    nonce: Option<&str>,
    source: Option<&str>,
) -> bool {
    policies
        .iter()
        .all(|policy| csp_policy_allows_inline_script(policy, nonce, source))
}

/// Compute the CSP-script hash for an inline script body. Per
/// [CSP3 §6.4.2.3.1](https://www.w3.org/TR/CSP3/#match-element-to-source-list)
/// the body bytes are hashed verbatim (no whitespace normalisation),
/// then base64-encoded. The result is what the page declares as
/// `'sha256-...'` / `'sha384-...'` / `'sha512-...'` in its CSP and the
/// script tag's contents must match byte-for-byte. Returns one tuple
/// per supported algorithm so callers can do a single pass over the
/// declared hashes and match by algorithm.
fn csp_script_hashes(source: &str) -> [(&'static str, String); 3] {
    use base64::Engine;
    use sha2::{Digest, Sha256, Sha384, Sha512};
    let bytes = source.as_bytes();
    let sha256 = Sha256::digest(bytes);
    let sha384 = Sha384::digest(bytes);
    let sha512 = Sha512::digest(bytes);
    let b64 = base64::engine::general_purpose::STANDARD;
    [
        ("sha256", b64.encode(sha256)),
        ("sha384", b64.encode(sha384)),
        ("sha512", b64.encode(sha512)),
    ]
}

/// True iff the CSP `'<algo>-<value>'` token matches one of the
/// algorithm/hash pairs computed for the inline script body.
fn csp_inline_hash_token_matches(token: &str, hashes: &[(&'static str, String); 3]) -> bool {
    let trimmed = token.trim();
    let Some(inner) = trimmed
        .strip_prefix('\'')
        .and_then(|s| s.strip_suffix('\''))
    else {
        return false;
    };
    let Some((algo_lower, value)) = inner.split_once('-') else {
        return false;
    };
    let algo_lower = algo_lower.to_ascii_lowercase();
    hashes.iter().any(|(name, hash)| {
        if *name != algo_lower {
            return false;
        }
        normalise_csp_b64(value) == normalise_csp_b64(hash)
    })
}

fn normalise_csp_b64(value: &str) -> String {
    value
        .trim_end_matches('=')
        .replace('-', "+")
        .replace('_', "/")
}

pub(crate) fn csp_allows_external_script(
    policies: &[String],
    page_url: &str,
    script_url: &str,
    nonce: Option<&str>,
) -> bool {
    policies
        .iter()
        .all(|policy| csp_policy_allows_external_script(policy, page_url, script_url, nonce))
}

fn csp_policy_allows_inline_script(
    policy: &str,
    nonce: Option<&str>,
    source: Option<&str>,
) -> bool {
    let Some(tokens) = csp_script_source_tokens(policy) else {
        return true;
    };
    let inline_hashes = source.map(csp_script_hashes);
    tokens.iter().any(|token| {
        if csp_token_eq(token, "'unsafe-inline'") {
            return true;
        }
        if nonce.is_some_and(|nonce| csp_nonce_token_matches(token, nonce)) {
            return true;
        }
        if let Some(hashes) = &inline_hashes {
            if csp_inline_hash_token_matches(token, hashes) {
                return true;
            }
        }
        false
    })
}

fn csp_policy_allows_external_script(
    policy: &str,
    page_url: &str,
    script_url: &str,
    nonce: Option<&str>,
) -> bool {
    let Some(tokens) = csp_script_source_tokens(policy) else {
        return true;
    };
    if tokens.iter().any(|token| csp_token_eq(token, "'none'")) {
        return false;
    }
    // CSP3 §6.4.2.3.2: an external script with a `nonce` attribute
    // matching any `'nonce-...'` source token is allowed irrespective
    // of host allowlists. Real-world deployments (TripAdvisor, Reddit,
    // GitHub, Next.js apps) ship `script-src-elem 'nonce-X'
    // 'strict-dynamic'` and rely on this rule to authorize their CDN
    // chunks — without it, every external chunk lives behind a host
    // allowlist that isn't there, the engine 7-of-7 blocks the page's
    // own scripts as a "CSP violation", and the React app never
    // hydrates.
    if let Some(nonce) = nonce {
        if tokens
            .iter()
            .any(|token| csp_nonce_token_matches(token, nonce))
        {
            return true;
        }
    }
    // `'strict-dynamic'` (CSP3 §6.4.2.3.2 step 4) says: ignore all
    // host-source expressions. Only nonce / hash matches authorize
    // a script. Because the engine doesn't track which scripts were
    // "injected by a trusted script" (the spec's other authorization
    // path), we err on the side of the page working: if the directive
    // is strict-dynamic and the script has no nonce match, fall back
    // to host tokens so we don't over-block. Real Chrome's behaviour
    // for static `<script src>` here is "no", but the cost of being
    // strict here is that a page with strict-dynamic + a static script
    // tag without a nonce is completely broken — and many sites
    // (especially analytics) inject these tags in HTML responses
    // before the server-side render adds nonces. The web is messy,
    // and the trade-off favours fewer false positives.
    let _strict_dynamic = tokens
        .iter()
        .any(|token| csp_token_eq(token, "'strict-dynamic'"));
    tokens
        .iter()
        .any(|token| csp_source_token_allows_url(token, page_url, script_url))
}

fn csp_script_source_tokens(policy: &str) -> Option<Vec<String>> {
    let directives = policy.split(';').filter_map(|directive| {
        let mut parts = directive.split_ascii_whitespace();
        let name = parts.next()?.to_ascii_lowercase();
        let tokens = parts.map(str::to_string).collect::<Vec<_>>();
        Some((name, tokens))
    });
    let mut script_src_elem = None;
    let mut script_src = None;
    let mut default_src = None;
    for (name, tokens) in directives {
        if name == "script-src-elem" {
            script_src_elem = Some(tokens);
        } else if name == "script-src" {
            script_src = Some(tokens);
        } else if name == "default-src" {
            default_src = Some(tokens);
        }
    }
    script_src_elem.or(script_src).or(default_src)
}

fn csp_source_token_allows_url(token: &str, page_url: &str, target_url: &str) -> bool {
    let token = token.trim();
    if token.is_empty()
        || csp_token_eq(token, "'none'")
        || csp_token_eq(token, "'unsafe-inline'")
        || csp_token_eq(token, "'unsafe-eval'")
        || csp_token_eq(token, "'wasm-unsafe-eval'")
        || csp_token_eq(token, "'strict-dynamic'")
        || csp_token_eq(token, "'report-sample'")
        || csp_token_eq(token, "'unsafe-hashes'")
        || token.starts_with("'nonce-")
        || token.starts_with("'sha")
    {
        return false;
    }
    if token == "*" {
        // CSP3 §6.7.2.5: bare `*` matches any URL whose scheme is not one of
        // `data:`, `blob:`, `filesystem:`, `mediastream:` (the "protected
        // schemes" carve-out). Everything else (http/https/ws/wss/ftp/...) is
        // allowed.
        if let Ok(parsed) = Url::parse(target_url) {
            let scheme = parsed.scheme();
            return !matches!(scheme, "data" | "blob" | "filesystem" | "mediastream");
        }
        return false;
    }
    if csp_token_eq(token, "'self'") {
        return serialized_origin(page_url)
            .zip(serialized_origin(target_url))
            .is_some_and(|(page, target)| page == target);
    }

    let Ok(target) = Url::parse(target_url) else {
        return false;
    };
    let target_scheme = target.scheme().to_ascii_lowercase();
    let target_host = target.host_str().unwrap_or("").to_ascii_lowercase();
    let target_path = target.path();

    let (scheme_part, after_scheme) = if let Some(idx) = token.find("://") {
        let scheme = token[..idx].to_ascii_lowercase();
        (Some(scheme), &token[idx + 3..])
    } else if let Some(scheme) = token.strip_suffix(':').filter(|s| !s.contains('/')) {
        // Scheme-only source like `https:`.
        return target_scheme.eq_ignore_ascii_case(scheme);
    } else {
        (None, token)
    };

    if let Some(ref scheme) = scheme_part {
        if !target_scheme.eq_ignore_ascii_case(scheme) {
            return false;
        }
    } else {
        // No explicit scheme: scheme must match page scheme, with the CSP
        // upgrade rule that http page sources also allow https targets.
        let page_scheme = Url::parse(page_url)
            .map(|u| u.scheme().to_ascii_lowercase())
            .unwrap_or_default();
        if target_scheme != page_scheme && !(page_scheme == "http" && target_scheme == "https") {
            return false;
        }
    }

    let (host_port, path_part) = match after_scheme.find('/') {
        Some(idx) => (&after_scheme[..idx], Some(&after_scheme[idx..])),
        None => (after_scheme, None),
    };

    // Host + optional port. The host part may contain `:` only as the
    // separator before the port; IPv6 isn't supported in CSP host sources.
    let (host_expr, port_expr) = match host_port.rfind(':') {
        Some(idx) => (
            &host_port[..idx],
            Some(host_port[idx + 1..].to_ascii_lowercase()),
        ),
        None => (host_port, None),
    };
    let host_expr = host_expr.to_ascii_lowercase();

    // Host match.
    if host_expr.is_empty() {
        return false;
    }
    if host_expr == "*" {
        // any host
    } else if let Some(suffix) = host_expr.strip_prefix("*.") {
        // CSP3 spec: `*.example.com` matches subdomains of `example.com`,
        // i.e. `target_host` must end with `.example.com`. Real browsers
        // also permit the apex host (`example.com`) for many sites; we
        // mirror that to avoid over-blocking.
        let suffix = suffix.to_ascii_lowercase();
        let dot_suffix = format!(".{suffix}");
        if !(target_host == suffix || target_host.ends_with(&dot_suffix)) {
            return false;
        }
    } else if target_host != host_expr {
        return false;
    }

    // Port match.
    let scheme_for_default = scheme_part.as_deref().unwrap_or(target_scheme.as_str());
    let target_port_or_default = target
        .port_or_known_default()
        .or_else(|| default_port_for_scheme(scheme_for_default));
    if let Some(ref port_expr) = port_expr {
        if port_expr != "*" {
            if let Ok(expected_port) = port_expr.parse::<u16>() {
                if target_port_or_default != Some(expected_port) {
                    return false;
                }
            } else {
                return false;
            }
        }
    } else {
        // No port in source expression: target must be on the scheme's
        // default port (or have no explicit port, which `port_or_known_default`
        // already collapses to the default).
        if let Some(default) = default_port_for_scheme(scheme_for_default) {
            if target_port_or_default != Some(default) {
                return false;
            }
        }
    }

    // Path match.
    if let Some(path_expr) = path_part {
        // Strip query/fragment from the source expression — CSP3 only
        // matches against the path component.
        let path_expr = path_expr
            .split('?')
            .next()
            .unwrap_or("")
            .split('#')
            .next()
            .unwrap_or("");
        if path_expr.ends_with('/') {
            if !target_path.starts_with(path_expr) {
                return false;
            }
        } else if !path_expr.is_empty() && target_path != path_expr {
            return false;
        }
    }

    true
}

fn default_port_for_scheme(scheme: &str) -> Option<u16> {
    match scheme.to_ascii_lowercase().as_str() {
        "http" | "ws" => Some(80),
        "https" | "wss" => Some(443),
        "ftp" => Some(21),
        _ => None,
    }
}

fn csp_token_eq(token: &str, expected: &str) -> bool {
    token.eq_ignore_ascii_case(expected)
}

fn csp_nonce_token_matches(token: &str, nonce: &str) -> bool {
    token
        .trim()
        .strip_prefix("'nonce-")
        .and_then(|value| value.strip_suffix('\''))
        .is_some_and(|expected| expected == nonce)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn header_collection_filters_empty() {
        let mut headers = BTreeMap::new();
        headers.insert(
            "Content-Security-Policy".to_string(),
            vec!["script-src 'self'".to_string(), "".to_string()],
        );
        let policies = csp_policies_from_response_headers(&headers);
        assert_eq!(policies, vec!["script-src 'self'".to_string()]);
    }

    #[test]
    fn inline_script_allowed_by_unsafe_inline() {
        let policies = vec!["script-src 'unsafe-inline'".to_string()];
        assert!(csp_allows_inline_script(&policies, None, Some("alert(1)")));
    }

    #[test]
    fn inline_script_allowed_by_matching_sha256_hash() {
        let source = "console.log('ok')";
        let hashes = csp_script_hashes(source);
        let sha256 = &hashes[0].1;
        let policy = format!("script-src 'sha256-{sha256}'");
        let policies = vec![policy];
        assert!(csp_allows_inline_script(&policies, None, Some(source)));
    }

    #[test]
    fn inline_script_blocked_when_hash_mismatches() {
        let policies = vec!["script-src 'sha256-deadbeef'".to_string()];
        assert!(!csp_allows_inline_script(
            &policies,
            None,
            Some("alert('mismatch')")
        ));
    }

    #[test]
    fn external_script_allowed_by_self_when_same_origin() {
        let policies = vec!["script-src 'self'".to_string()];
        assert!(csp_allows_external_script(
            &policies,
            "https://example.com/page",
            "https://example.com/app.js",
            None,
        ));
    }

    #[test]
    fn external_script_blocked_by_self_on_cross_origin() {
        let policies = vec!["script-src 'self'".to_string()];
        assert!(!csp_allows_external_script(
            &policies,
            "https://example.com/page",
            "https://cdn.evil.example/app.js",
            None,
        ));
    }

    #[test]
    fn external_script_allowed_by_host_wildcard() {
        // Real-world example: Twitter's CSP allows `https://*.twimg.com`,
        // and Twitter loads scripts from `abs.twimg.com`. The wildcard
        // matcher must accept that subdomain.
        let policies = vec!["script-src 'self' https://*.twimg.com".to_string()];
        assert!(csp_allows_external_script(
            &policies,
            "https://x.com/",
            "https://abs.twimg.com/responsive-web/client-web/main.05927b2a.js",
            None,
        ));
    }

    #[test]
    fn external_script_blocked_by_host_wildcard_on_unrelated_origin() {
        let policies = vec!["script-src https://*.twimg.com".to_string()];
        assert!(!csp_allows_external_script(
            &policies,
            "https://x.com/",
            "https://evil.example/payload.js",
            None,
        ));
    }

    #[test]
    fn external_script_allowed_by_scheme_only_token() {
        let policies = vec!["script-src https:".to_string()];
        assert!(csp_allows_external_script(
            &policies,
            "https://example.com/",
            "https://cdn.example/app.js",
            None,
        ));
        assert!(!csp_allows_external_script(
            &policies,
            "https://example.com/",
            "http://cdn.example/app.js",
            None,
        ));
    }

    #[test]
    fn external_script_allowed_by_star_token() {
        let policies = vec!["script-src *".to_string()];
        assert!(csp_allows_external_script(
            &policies,
            "https://example.com/",
            "https://cdn.example/app.js",
            None,
        ));
        assert!(!csp_allows_external_script(
            &policies,
            "https://example.com/",
            "data:text/javascript,alert(1)",
            None,
        ));
    }

    #[test]
    fn external_script_allowed_by_path_prefix() {
        let policies = vec!["script-src https://cdn.example/assets/".to_string()];
        assert!(csp_allows_external_script(
            &policies,
            "https://example.com/",
            "https://cdn.example/assets/app.js",
            None,
        ));
        assert!(!csp_allows_external_script(
            &policies,
            "https://example.com/",
            "https://cdn.example/other/app.js",
            None,
        ));
    }

    #[test]
    fn external_script_allowed_by_explicit_port() {
        let policies = vec!["script-src https://cdn.example:8443".to_string()];
        assert!(csp_allows_external_script(
            &policies,
            "https://example.com/",
            "https://cdn.example:8443/app.js",
            None,
        ));
        assert!(!csp_allows_external_script(
            &policies,
            "https://example.com/",
            "https://cdn.example/app.js",
            None,
        ));
    }

    #[test]
    fn external_script_allowed_when_default_port_omitted() {
        let policies = vec!["script-src https://cdn.example".to_string()];
        assert!(csp_allows_external_script(
            &policies,
            "https://example.com/",
            "https://cdn.example:443/app.js",
            None,
        ));
    }
}
