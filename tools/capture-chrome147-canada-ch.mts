/**
 * Drive real Chrome 147 (system install) at /Applications/Google Chrome.app
 * via puppeteer.connect after launching it manually with --host-resolver-rules
 * pointing at our local passthrough capture proxy. The proxy captures the
 * outbound ClientHello to /tmp/chrome147-canada-ch.bin and ferries bytes to
 * the real upstream so the page actually loads (which is what triggers the
 * connection in Chrome's loader).
 *
 * Run after starting `tools/tls-passthrough-capture.mts --port 18443
 * --upstream-host www.canada.ca --upstream-port 443 --out /tmp/chrome147-ch.bin`
 * in another terminal.
 */
import { spawn } from "node:child_process";
import puppeteer from "puppeteer-core";
import fs from "node:fs";
import path from "node:path";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const userData = "/tmp/chrome147-capture-profile";
fs.rmSync(userData, { recursive: true, force: true });
fs.mkdirSync(userData, { recursive: true });

// Launch Chrome with rules redirecting canada.ca:443 to 127.0.0.1:18443
const args = [
  `--user-data-dir=${userData}`,
  `--host-resolver-rules=MAP www.canada.ca:443 127.0.0.1:18443`,
  "--ignore-certificate-errors",
  "--disable-blink-features=AutomationControlled",
  "--remote-debugging-port=9333",
  "--no-default-browser-check",
  "--no-first-run",
  "https://www.canada.ca/",
];

const child = spawn(CHROME, args, { stdio: "ignore", detached: false });
console.log(`launched chrome pid=${child.pid}`);

// Give Chrome 8s to initiate the connection, then quit
setTimeout(() => {
  child.kill("SIGTERM");
  console.log("killed chrome");
  process.exit(0);
}, 10_000);
