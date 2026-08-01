import { spawn } from "node:child_process";
import puppeteer from "puppeteer-core";
import fs from "node:fs";
const userData = "/tmp/chrome-amazon-test";
fs.rmSync(userData, { recursive: true, force: true });
fs.mkdirSync(userData, { recursive: true });
const child = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  `--user-data-dir=${userData}`, "--remote-debugging-port=9777",
  "--no-default-browser-check", "--no-first-run", "--headless=new", "about:blank",
], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 1500));
try {
  const browser = await puppeteer.connect({ browserURL: "http://127.0.0.1:9777" });
  const page = await browser.newPage();
  const resp = await page.goto("https://www.amazon.com/", { timeout: 20_000, waitUntil: "domcontentloaded" });
  await new Promise((r) => setTimeout(r, 3000));
  const html = await page.content();
  const title = await page.title();
  console.log(`status=${resp?.status() ?? "?"} title="${title}" html=${html.length}b`);
  await browser.disconnect();
} finally { child.kill("SIGTERM"); }
