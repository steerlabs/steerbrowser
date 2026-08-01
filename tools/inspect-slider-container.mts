import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { engineFetch, chromeFetch } from "../src/browser/fetch.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";

const profile = getDefaultProfile();
const jar = new CookieJar();

await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 30000 });
const r1 = await chromeFetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  { profile, cookieJar: jar, timeout: 30000, referrer: "https://www.yelp.com/sf" });
const cfg = extractDataDomeConfig(await r1.response.text())!;
const url = `https://${cfg.host}/captcha/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&t=${cfg.t}&referer=${encodeURIComponent("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco")}&s=${cfg.s}&e=${cfg.e}&dm=cd`;

const c = await engineFetch(url, { profile, cookieJar: jar, timeout: 30000, referrer: "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", destination: "iframe" });
const html = await c.response.text();

const rt = new PageRuntime();
await rt.load({ html, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: true });
await new Promise(r => setTimeout(r, 3500));
const probe = await rt.render({
  scriptTimeout: 5000, skipExtraction: true,
  evaluation: { expression: `
    const container = document.querySelector('.sliderContainer');
    if (!container) return JSON.stringify({error: 'no sliderContainer'});
    const allChildren = Array.from(container.querySelectorAll('*')).slice(0, 30);
    return JSON.stringify({
      containerRect: container.getBoundingClientRect(),
      containerHTML: container.outerHTML.slice(0, 2000),
      children: allChildren.map(c => ({
        tag: c.tagName, id: c.id, cls: c.className,
        text: (c.textContent || '').slice(0, 40),
        rect: c.getBoundingClientRect(),
      })),
    }, null, 2);
  ` },
});
await rt.close();
console.log((probe as any).evaluationResult);
process.exit(0);
