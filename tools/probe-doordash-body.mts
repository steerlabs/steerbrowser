import { Impit } from "impit";

const c = new Impit({ browser: "chrome" });
const r = await c.fetch("https://www.doordash.com/", { method: "GET" });
const body = await r.text();
console.log("status:", r.status);
console.log("bytes:", body.length);
console.log("headers:");
const headerObj = Object.fromEntries((r.headers as any));
for (const [k, v] of Object.entries(headerObj)) console.log("  ", k, "=", v);
console.log("---body first 1KB---");
console.log(body.slice(0, 1000));
console.log("---body 1-2KB---");
console.log(body.slice(1000, 2000));
console.log("---contains markers---");
for (const marker of ["challenge-platform", "challenges.cloudflare", "cf_chl_", "cf-mitigated", "ray-id", "h-captcha", "managed-challenge", "_cf_bm", "Just a moment", "ddg_", "datadome"]) {
  if (body.includes(marker)) console.log("  HAS", marker);
}
