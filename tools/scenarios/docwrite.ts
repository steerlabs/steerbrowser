import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

// document.write of a <script> while an inline script is executing: the
// written script is parser-inserted and MUST run. This guards the un-flag
// in document.write against the new "already started" logic.
const PAGE = `<!doctype html><html><head><title>docwrite</title></head><body>
<div id="out">start</div>
<script>
  document.write('<scr' + 'ipt>window.__docWriteRan = true;<\\/scr' + 'ipt>');
</script>
</body></html>`;

async function main() {
  const dataUrl = "data:text/html;base64," + Buffer.from(PAGE, "utf8").toString("base64");
  const rt = new NativeRuntime(process.env.STEER_URL ?? "http://127.0.0.1:8788", {});
  try {
    await rt.load({ html: "", url: dataUrl, profile: PROFILE, timeout: 30_000, scriptTimeout: 0, skipExtraction: true });
    const ev = await rt.evaluate(
      `JSON.stringify({ docWriteScriptRan: window.__docWriteRan === true })`,
      { timeoutMs: 10_000 },
    );
    console.log(JSON.stringify(typeof ev.value === "string" ? JSON.parse(ev.value) : ev.value, null, 2));
  } catch (e) {
    console.log(`FAIL: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await rt.close().catch(() => {});
  }
}
main();
