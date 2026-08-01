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
const ddHtml = await r1.response.text();
const cfg = extractDataDomeConfig(ddHtml)!;
const url = `https://${cfg.host}/captcha/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&t=${cfg.t}&referer=${encodeURIComponent("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco")}&s=${cfg.s}&e=${cfg.e}&dm=cd`;

const c = await engineFetch(url, { profile, cookieJar: jar, timeout: 30000, referrer: "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", destination: "iframe" });
const html = await c.response.text();

const rt = new PageRuntime();
await rt.load({ html, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: true });
await new Promise(r => setTimeout(r, 3500));
const probe = await rt.render({
  scriptTimeout: 5000, skipExtraction: true,
  evaluation: { expression: `
    const selectors = ['.slider', '#ddv1-captcha-slider', '.captcha__human__button',
      '[class*=slider]', '[class*=handle]', '.captcha__puzzle',
      'input[type=range]', '#captcha__puzzle', '.captcha__element',
      '.captcha__container', '[data-dd-captcha]'];
    const results = {};
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      results[sel] = el ? { tag: el.tagName, id: el.id, cls: el.className, text: (el.textContent || '').slice(0, 60) } : null;
    }
    results['__bodyClasses'] = document.body.className;
    results['__bodyTextSample'] = (document.body.textContent || '').slice(0, 500).replace(/\\s+/g, ' ').trim();
    results['__allTopLevelInputs'] = Array.from(document.querySelectorAll('input,button')).slice(0, 15).map(el => el.tagName + '#' + el.id + '.' + el.className);
    results['__divWithSlider'] = Array.from(document.querySelectorAll('div')).filter(d => /slider|puzzle|captcha/i.test(d.className)).slice(0, 10).map(d => d.className);
    results['__captchaCallbackExists'] = typeof window.captchaCallback;
    results['__noPuzzle'] = window.ddm?.noPuzzle;
    return JSON.stringify(results, null, 2);
  ` },
});
await rt.close();
console.log((probe as any).evaluationResult);
process.exit(0);
