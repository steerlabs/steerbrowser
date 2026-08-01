/**
 * Use real Chrome (puppeteer) to solve booking.com's AWS WAF challenge,
 * then compare the resulting aws-waf-token + verify request payload to
 * what our renderer produces. The shape diff identifies the gap.
 */
import puppeteer from "puppeteer";
import { writeFileSync } from "node:fs";

const browser = await puppeteer.launch({
  headless: true,
  args: ["--no-sandbox"],
});

try {
  const page = await browser.newPage();
  await page.setUserAgent(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36",
  );

  const captured: any[] = [];
  page.on("request", (req) => {
    const u = req.url();
    if (u.includes("__challenge_") || u.includes("awswaf")) {
      captured.push({
        kind: "request",
        method: req.method(),
        url: u,
        headers: req.headers(),
        postData: req.postData()?.slice(0, 3000),
      });
    }
  });
  page.on("response", async (res) => {
    const u = res.url();
    if (u.includes("__challenge_") || u.includes("awswaf")) {
      let body = "";
      try {
        const buf = await res.buffer();
        body = buf.toString("utf8").slice(0, 2000);
      } catch {}
      captured.push({
        kind: "response",
        status: res.status(),
        url: u,
        body,
      });
    }
  });

  await page.goto("https://www.booking.com/", { waitUntil: "networkidle0", timeout: 60_000 });

  const cookies = await page.cookies("https://www.booking.com/");
  console.log("\n=== Cookies after solve (real Chrome) ===");
  for (const c of cookies) {
    console.log(`  ${c.name}=${(c.value ?? "").slice(0, 80)}... domain=${c.domain}`);
  }
  const wafCookie = cookies.find((c) => c.name === "aws-waf-token");
  console.log(`\naws-waf-token full value:\n${wafCookie?.value ?? "MISSING"}`);

  console.log(`\n=== Network capture (${captured.length} entries) ===`);
  writeFileSync("/tmp/aws-waf-real-chrome-capture.json", JSON.stringify(captured, null, 2));
  for (const e of captured) {
    if (e.kind === "request") {
      console.log(`\n  ${e.method} ${e.url}`);
      if (e.postData) {
        console.log(`    POST body (${e.postData.length}b): ${e.postData}`);
      }
    } else {
      console.log(`  -> ${e.status} ${e.url}`);
      console.log(`    res: ${e.body}`);
    }
  }
} finally {
  await browser.close();
}
