#!/usr/bin/env node
/**
 * Compare steer (baseURL) vs Chromium (Playwright) access on anti-bot sites.
 * Usage: node tools/stealth2-probe.mjs --steer http://127.0.0.1:9159 --label after
 */
import { chromium } from "playwright";

const args = process.argv.slice(2);
const steerBase = args.includes("--steer")
  ? args[args.indexOf("--steer") + 1]
  : "http://127.0.0.1:9159";
const label = args.includes("--label")
  ? args[args.indexOf("--label") + 1]
  : "probe";
const skipChrome = args.includes("--skip-chrome");
const chromePath =
  args.includes("--chrome")
    ? args[args.indexOf("--chrome") + 1]
    : "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const SITES = [
  { name: "ebay-search", url: "https://www.ebay.com/sch/i.html?_nkw=headphones" },
  { name: "homedepot", url: "https://www.homedepot.com/" },
  { name: "stackoverflow", url: "https://stackoverflow.com/questions" },
  { name: "bestbuy", url: "https://www.bestbuy.com/" },
  { name: "airbnb", url: "https://www.airbnb.com/" },
  { name: "dell", url: "https://www.dell.com/en-us" },
  { name: "wikipedia", url: "https://en.wikipedia.org/wiki/Large_language_model" },
];

async function steerFetch(url) {
  const create = await fetch(`${steerBase}/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  const created = await create.json();
  const id = created.sessionId || created.result?.sessionId;
  if (!id) throw new Error(`no session: ${JSON.stringify(created).slice(0, 200)}`);
  const nav = await fetch(`${steerBase}/sessions/${id}/navigate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url, timeoutMs: 45000 }),
  });
  const navBody = await nav.json();
  const evalRes = await fetch(`${steerBase}/sessions/${id}/evaluate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      expression: `(() => ({
        title: document.title,
        url: location.href,
        textLen: (document.body && document.body.innerText || '').length,
        htmlLen: (document.documentElement && document.documentElement.outerHTML || '').length,
        hasAbck: document.cookie.includes('_abck='),
        abckTrusted: /_abck=[^;]*~0~/.test(document.cookie) && !/_abck=[^;]*~-1~/.test(document.cookie),
        hasBmSz: document.cookie.includes('bm_sz='),
        hasCfClearance: document.cookie.includes('cf_clearance='),
        challengeMarkers: {
          pardon: /pardon our interruption/i.test(document.title + (document.body?.innerText || '')),
          cpt: !!document.getElementById('sec-if-cpt-container'),
          justMoment: /just a moment/i.test(document.title),
          accessDenied: /access denied/i.test(document.title),
        },
        ua: navigator.userAgent,
      }))()`,
    }),
  });
  const evaluated = await evalRes.json();
  let hev = null;
  try {
    const hevRes = await fetch(`${steerBase}/sessions/${id}/evaluate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        expression: `(async () => {
          const v = await navigator.userAgentData.getHighEntropyValues([
            'architecture','bitness','wow64','formFactors','platformVersion','uaFullVersion'
          ]);
          return {
            brands: navigator.userAgentData.brands,
            ...v,
            connectionType: navigator.connection && navigator.connection.type,
          };
        })()`,
        awaitPromise: true,
      }),
    });
    hev = await hevRes.json();
  } catch (e) {
    hev = { error: String(e) };
  }
  await fetch(`${steerBase}/sessions/${id}`, { method: "DELETE" }).catch(() => {});
  const value = evaluated.value ?? evaluated.result?.value ?? evaluated;
  const challenge =
    navBody.state?.challenge ??
    navBody.challenge ??
    navBody.observation?.challenge ??
    null;
  const agentNext = navBody.state?.agentNext ?? navBody.agentNext ?? null;
  return {
    status: nav.status,
    challenge,
    agentNext,
    value,
    hev: hev?.value ?? hev?.result?.value ?? hev,
    title: navBody.state?.title ?? navBody.title,
  };
}

async function chromeFetch(url) {
  const browser = await chromium.launch({
    headless: true,
    executablePath: chromePath,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const page = await browser.newPage();
  let status = 0;
  page.on("response", (r) => {
    if (r.request().resourceType() === "document" && !status) {
      status = r.status();
    }
  });
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
  } catch (e) {
    // keep going — capture whatever rendered
  }
  await page.waitForTimeout(2500);
  const value = await page.evaluate(() => ({
    title: document.title,
    url: location.href,
    textLen: (document.body && document.body.innerText || "").length,
    htmlLen: (document.documentElement && document.documentElement.outerHTML || "").length,
    hasAbck: document.cookie.includes("_abck="),
    abckTrusted:
      /_abck=[^;]*~0~/.test(document.cookie) &&
      !/_abck=[^;]*~-1~/.test(document.cookie),
    hasBmSz: document.cookie.includes("bm_sz="),
    hasCfClearance: document.cookie.includes("cf_clearance="),
    challengeMarkers: {
      pardon: /pardon our interruption/i.test(
        document.title + (document.body?.innerText || "")
      ),
      cpt: !!document.getElementById("sec-if-cpt-container"),
      justMoment: /just a moment/i.test(document.title),
      accessDenied: /access denied/i.test(document.title),
    },
    ua: navigator.userAgent,
  }));
  let hev = null;
  try {
    hev = await page.evaluate(async () => {
      const v = await navigator.userAgentData.getHighEntropyValues([
        "architecture",
        "bitness",
        "wow64",
        "formFactors",
        "platformVersion",
        "uaFullVersion",
      ]);
      return {
        brands: navigator.userAgentData.brands,
        ...v,
        connectionType: navigator.connection && navigator.connection.type,
      };
    });
  } catch (e) {
    hev = { error: String(e) };
  }
  await browser.close();
  return { status, value, hev };
}

function blocked(v) {
  if (!v) return true;
  return (
    v.challengeMarkers?.pardon ||
    v.challengeMarkers?.cpt ||
    v.challengeMarkers?.justMoment ||
    v.challengeMarkers?.accessDenied ||
    (v.textLen || 0) < 500
  );
}

function summarize(name, steer, chrome) {
  const s = steer?.value || {};
  const c = chrome?.value || {};
  return {
    name,
    steer: {
      textLen: s.textLen,
      htmlLen: s.htmlLen,
      title: String(s.title || "").slice(0, 80),
      blocked: blocked(s),
      abckTrusted: s.abckTrusted,
      hasAbck: s.hasAbck,
      hasBmSz: s.hasBmSz,
      challengeType:
        steer?.challenge?.type || steer?.agentNext?.challengeType || null,
      agentAction: steer?.agentNext?.action || null,
      hev: steer?.hev,
      error: steer?.error || null,
    },
    chrome: chrome
      ? {
          textLen: c.textLen,
          htmlLen: c.htmlLen,
          title: String(c.title || "").slice(0, 80),
          blocked: blocked(c),
          abckTrusted: c.abckTrusted,
          hasAbck: c.hasAbck,
          hasBmSz: c.hasBmSz,
          hev: chrome.hev,
          error: chrome.error || null,
        }
      : null,
    verdict: !chrome
      ? blocked(s)
        ? "steer-blocked"
        : "steer-ok"
      : blocked(s) && blocked(c)
        ? "shared-ip-or-both-blocked"
        : blocked(s) && !blocked(c)
          ? "steer-only-block"
          : !blocked(s) && blocked(c)
            ? "chrome-only-block"
            : "both-ok",
  };
}

const results = [];
for (const site of SITES) {
  process.stderr.write(`[${label}] ${site.name} steer...\n`);
  let steer = null;
  try {
    steer = await steerFetch(site.url);
  } catch (e) {
    steer = { error: String(e), value: null };
  }
  let chrome = null;
  if (!skipChrome) {
    process.stderr.write(`[${label}] ${site.name} chrome...\n`);
    try {
      chrome = await chromeFetch(site.url);
    } catch (e) {
      chrome = { error: String(e), value: null };
    }
  }
  results.push(summarize(site.name, steer, chrome));
}
console.log(JSON.stringify({ label, steerBase, results }, null, 2));
