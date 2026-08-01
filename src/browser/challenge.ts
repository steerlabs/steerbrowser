// DataDome detection — the legacy IR-code solver in `datadome.ts` has
// been retired (the native engine handles the fingerprint surface in
// V8 directly), so the challenge module now only carries the
// lightweight HTML pattern matcher needed to classify a response.
function isDataDomeChallenge(html: string): boolean {
  if (!html.includes("var dd=")) return false;
  return html.includes("cid':") ||
    html.includes("'cid'") ||
    html.includes('"cid":') ||
    html.includes("captcha-delivery.com");
}

export type ChallengeType =
  | "reddit"
  | "cloudflare"
  | "cloudflare-turnstile"
  | "aws-waf"
  | "akamai"
  | "kasada"
  | "datadome"
  | "perimeterx"
  | "incapsula"
  | "generic-captcha"
  | "js-redirect"
  | "none";

export interface ChallengeInfo {
  type: ChallengeType;
  challengeValue?: string;
  formAction?: string;
  token?: string;
  challengeHtml?: string;
  redirectUrl?: string;
}

const MAX_CHALLENGE_PAGE_SIZE = 15000;
const MAX_AKAMAI_CHALLENGE_SIZE = 30000;

const REAL_BROWSER_CHALLENGES = new Set<ChallengeType>([
  "cloudflare-turnstile",
  "generic-captcha",
]);

const META_REFRESH_RE = /<meta[^>]*http-equiv=["']refresh["'][^>]*content=["']\d+;\s*url=([^"']+)["']/i;
const JS_REDIRECT_RE = /window\.location(?:\.href)?\s*=\s*["']([^"']+)["']/;
const DOC_REDIRECT_RE = /document\.location(?:\.href)?\s*=\s*["']([^"']+)["']/;
const TITLE_RE = /<title>([^<]*)<\/title>/i;

export function extractTitle(html: string): string {
  return html.match(TITLE_RE)?.[1] ?? "";
}

function extractVisibleText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function detectChallenge(
  status: number,
  html: string,
  title: string,
): ChallengeInfo {
  const lower = html.toLowerCase();
  const lowerTitle = title.toLowerCase();
  const visibleLower = extractVisibleText(html).toLowerCase();

  // Reddit verification
  if (title.includes("Please wait for verification") || html.includes("Please wait for verification")) {
    const challengeMatch = html.match(/await\(async\s+\w+\s*=>\s*\w+\s*\+\s*\w+\)\("([a-f0-9]+)"\)/);
    const formMatch = html.match(/<form[^>]*action="([^"]+)"/);
    const tokenMatch = html.match(/name="token"\s+value="([^"]+)"/);
    if (challengeMatch) {
      return {
        type: "reddit",
        challengeValue: challengeMatch[1],
        formAction: formMatch?.[1] ?? "/",
        token: tokenMatch?.[1],
      };
    }
  }

  // Reddit's newer hard gate serves a large scripted page with a small
  // visible "Prove your humanity" challenge. It is not the older arithmetic
  // js_challenge flow above, so classify it as an interactive captcha/block
  // instead of treating it as accessible subreddit content.
  if (
    (lowerTitle.includes("prove your humanity") || visibleLower.includes("prove your humanity")) &&
    (lowerTitle.includes("reddit") || lower.includes("reddit.com") || lower.includes("redditinc.com"))
  ) {
    return { type: "generic-captcha", challengeHtml: html };
  }

  // Cloudflare Turnstile
  if (
    (html.includes("challenges.cloudflare.com/turnstile") || html.includes("cf-turnstile")) &&
    (
      status === 403 ||
      status === 429 ||
      status === 503 ||
      lowerTitle === "just a moment..." ||
      lower.includes("cf-challenge-running") ||
      lower.includes("please enable javascript and cookies") ||
      lower.includes("verify you are human")
    )
  ) {
    return { type: "cloudflare-turnstile", challengeHtml: html };
  }

  // Cloudflare managed challenge — detect by title, markers, or Cloudflare-specific patterns.
  // Pages can be larger than 15K (e.g. Indeed.com security check is ~64K).
  if (
    (status === 403 || status === 503) &&
    (
      title === "Just a moment..." ||
      html.includes("_cf_chl_opt") ||
      html.includes("cf-challenge-running") ||
      (lowerTitle.includes("security check") && lower.includes("cloudflare"))
    )
  ) {
    return { type: "cloudflare", challengeHtml: html };
  }

  // Kasada / KPSDK block pages
  if (
    html.length < 100000 &&
    (
      lower.includes("window.kpsdk") ||
      lower.includes("kpsdk.now") ||
      lower.includes("kpsdk")
    ) &&
    (
      lower.includes("your request could not be processed") ||
      lower.includes("reference id") ||
      lower.includes("unblockrequest@") ||
      lower.includes("please contact")
    )
  ) {
    return { type: "kasada", challengeHtml: html };
  }

  // Akamai Bot Manager — only on small challenge pages
  if (html.length < MAX_AKAMAI_CHALLENGE_SIZE) {
    if (
      html.includes("sensor_data") ||
      html.includes("bmak.js") ||
      (html.includes("_abck") && html.includes("challenge")) ||
      lower.includes("powered and protected by") && lower.includes("akamai") ||
      lower.includes("scf-akamai-logo") ||
      lower.includes("sec-if-cpt-container") ||
      lower.includes("behavioral-content") ||
      lower.includes("errors.edgesuite.net") ||
      lower.includes("reference error: 18.") ||
      lower.includes("unable to give you access to our site") ||
      lower.includes("you don't have permission to access") && lower.includes("on this server") ||
      // Standard Akamai challenge title used by eBay's /splashui/challenge,
      // Target's bot-detection landing, etc. Pages are ~10-30KB and emit
      // tracking pageId/pageName for Akamai-driven challenge instrumentation.
      lowerTitle.includes("pardon our interruption") ||
      lower.includes("pagename:'challengeget'") ||
      lower.includes('pagename:"challengeget"')
    ) {
      return { type: "akamai", challengeHtml: html };
    }
  }

  // DataDome — delegate to the canonical check (DataDome pages are usually small)
  if (html.length < 50000 && isDataDomeChallenge(html)) {
    return { type: "datadome", challengeHtml: html };
  }

  // PerimeterX / HUMAN Security — pages can exceed 15K
  if (html.includes("px-captcha") || html.includes("_pxVid") || (html.includes("_pxhd") && html.includes("challenge"))) {
    return { type: "perimeterx", challengeHtml: html };
  }

  // Incapsula / Imperva — distinguish challenge pages from legitimate pages
  // that embed Incapsula's protection script. A real challenge:
  //  - is small (< 5kb) OR returns 403/202
  //  - has obfuscated bootstrap JS or "Request unsuccessful"/"Incident ID" copy
  // Legitimate sites (e.g. aaa.com, AEM-on-Imperva) embed
  // `<script src="/_Incapsula_Resource?SWJIYLWA=...">` on full HTML pages.
  if (html.length < MAX_CHALLENGE_PAGE_SIZE) {
    const hasIncapMarker = html.includes("reese84") || html.includes("_Incapsula_Resource");
    if (hasIncapMarker) {
      const isBlockStatus = status === 403 || status === 202;
      const isTinyPage = html.length < 5000;
      const hasBlockCopy =
        html.includes("Request unsuccessful") ||
        html.includes("Incident ID") ||
        html.includes("incident-id") ||
        /iframe\s+id=["']main-iframe["']/i.test(html);
      if (isBlockStatus || isTinyPage || hasBlockCopy) {
        return { type: "incapsula", challengeHtml: html };
      }
    }
  }

  // AWS WAF (Amazon, IMDb)
  if (
    (status === 202 || status === 403) &&
    html.includes("awsWafCookieDomainList") &&
    html.includes("challenge.js") &&
    html.length < MAX_CHALLENGE_PAGE_SIZE
  ) {
    return { type: "aws-waf", challengeHtml: html };
  }

  // Generic captcha/block page
  if (lowerTitle === "bot or not?") {
    return { type: "generic-captcha", challengeHtml: html };
  }

  // DuckDuckGo anomaly challenge
  if (
    lower.includes("anomaly-modal") &&
    (
      lower.includes("bots use duckduckgo too") ||
      lower.includes("please complete the following challenge") ||
      lower.includes("select all squares containing")
    )
  ) {
    return { type: "generic-captcha", challengeHtml: html };
  }

  // Generic captcha/block page — increased size limit (some challenge pages are large)
  if ((status === 200 || status === 403 || status === 429 || status === 503) && html.length < 100000) {
    if (
      visibleLower.includes("captcha") || visibleLower.includes("robot check") ||
      visibleLower.includes("verify you are human") || visibleLower.includes("access denied") ||
      visibleLower.includes("bot or not") || visibleLower.includes("are you a robot") ||
      visibleLower.includes("prove you") ||
      (lowerTitle.includes("security check") && html.length < 80000) ||
      lowerTitle.includes("robot or human?") ||
      lowerTitle.includes("pardon our interruption") ||
      lowerTitle.includes("pow captcha")
    ) {
      return { type: "generic-captcha", challengeHtml: html };
    }
  }

  // JS/meta-refresh redirect (only small pages — likely challenge redirects)
  const redirectUrl = html.length < 5000 ? extractRedirectUrl(html) : null;
  if (redirectUrl) return { type: "js-redirect", redirectUrl };

  return { type: "none" };
}

export function needsRealBrowser(type: ChallengeType): boolean {
  return REAL_BROWSER_CHALLENGES.has(type);
}

export function isInteractiveVisualChallenge(info: ChallengeInfo): boolean {
  const html = info.challengeHtml ?? "";
  const lower = html.toLowerCase();
  if (info.type === "cloudflare-turnstile") {
    return (
      lower.includes("cf-turnstile") ||
      lower.includes("challenges.cloudflare.com/turnstile") ||
      lower.includes("turnstile") ||
      lower.includes("verify you are human")
    );
  }

  if (info.type !== "generic-captcha") {
    return false;
  }

  const recaptchaImageSelect =
    lower.includes("www.google.com/recaptcha/") ||
    lower.includes("www.recaptcha.net/recaptcha/") ||
    lower.includes("g-recaptcha") ||
    lower.includes("rc-imageselect") ||
    lower.includes("select all images");
  const hcaptchaImageSelect =
    lower.includes("hcaptcha.com") ||
    lower.includes("h-captcha") ||
    lower.includes("hcaptcha-checkbox") ||
    lower.includes("please click each image");
  return recaptchaImageSelect || hcaptchaImageSelect;
}

export function buildRedditChallengeUrl(info: ChallengeInfo, baseUrl: string): string | null {
  if (!info.challengeValue) return null;

  const solution = info.challengeValue + info.challengeValue;
  try {
    const url = new URL(info.formAction ?? "/", baseUrl);
    url.searchParams.set("solution", solution);
    url.searchParams.set("js_challenge", "1");
    if (info.token) url.searchParams.set("token", info.token);
    return url.href;
  } catch {
    return null;
  }
}

function extractRedirectUrl(html: string): string | null {
  const meta = html.match(META_REFRESH_RE);
  if (meta) return meta[1]!;

  const js = html.match(JS_REDIRECT_RE);
  if (js) return js[1]!;

  const doc = html.match(DOC_REDIRECT_RE);
  if (doc) return doc[1]!;

  return null;
}
