/**
 * Run 3 independent cold probes and record IR codes from each. If the
 * set is stable → deterministic plv2 checks we need to close. If the
 * set jitters → some codes are flaky (good: maybe a lucky roll passes).
 */
import { engineFetch } from "../src/browser/fetch.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { getXhrDebugLog, resetXhrDebugLog } from "../src/network/interceptor.js";

const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";

for (let run = 0; run < 3; run++) {
  const profile = selectProfile(1);
  const jar = new CookieJar();

  const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
  const h1 = await r1.response.text();
  const cfg = extractDataDomeConfig(h1)!;

  const interstitialUrl =
    `https://${cfg.host}/interstitial/` +
    `?initialCid=${encodeURIComponent(cfg.cid)}` +
    `&hash=${encodeURIComponent(cfg.hsh)}` +
    `&cid=${encodeURIComponent(cfg.cookie ?? cfg.cid)}` +
    `&referer=${encodeURIComponent(origin)}` +
    `&s=${cfg.s ?? ""}` +
    (cfg.e ? `&e=${cfg.e}` : "") +
    `&b=${cfg.b ?? ""}` +
    `&dm=cd`;

  const r2 = await engineFetch(interstitialUrl, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
  const h2 = await r2.response.text();

  const runtime = new PageRuntime();
  resetXhrDebugLog();
  await runtime.load({ html: h2, url: interstitialUrl, profile, cookieJar: jar, timeout: 35_000, captureNetwork: true });
  for (let i = 0; i < 4; i++) {
    await runtime.render({ scriptTimeout: 8000, captureNetwork: true, skipExtraction: true });
    await new Promise((r) => setTimeout(r, 1000));
  }
  await runtime.close();

  const post = getXhrDebugLog().find((e) => e.url.includes("/interstitial/") && (e as any).method === "POST");
  if (post?.responseBody) {
    const parsed = JSON.parse(post.responseBody);
    const u = new URL(parsed.url ?? "about:blank");
    const ir = u.searchParams.get("ir") ?? "";
    const view = parsed.view ?? "";
    const dm = u.searchParams.get("dm") ?? "";
    console.log(`run ${run}: view=${view} dm=${dm} ir=[${ir}]`);
  } else {
    console.log(`run ${run}: no POST captured`);
  }
}
process.exit(0);
