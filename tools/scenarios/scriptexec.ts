import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

const PAGE = `<!doctype html><html><head><title>scriptexec</title></head><body>
<div id="out">start</div>
<script>
  // Case A: createElement + appendChild (MUST execute, sync)
  (function () {
    var s = document.createElement('script');
    s.textContent = 'window.__caseA = true;';
    document.head.appendChild(s);
  })();
  // Case B: innerHTML script (must NOT execute per spec)
  (function () {
    var d = document.createElement('div');
    d.innerHTML = '<script>window.__caseB = true;<\\/script>';
    document.body.appendChild(d);
  })();
  // Case C: createElement with src (async/defer external) — execute after load
  // Case D: insertAdjacentHTML script (must NOT execute)
  document.body.insertAdjacentHTML('beforeend', '<script>window.__caseD = true;<\\/script>');
  // Case E: setAttribute via DOMParser then import node + append (frameworks do this)
  (function () {
    var tmpl = document.createElement('template');
    tmpl.innerHTML = '<script>window.__caseE_parsed = true;<\\/script>';
    var node = tmpl.content.firstChild;
    // cloning a script from template and appending: should execute
    var fresh = document.createElement('script');
    fresh.textContent = node.textContent;
    document.body.appendChild(fresh);
  })();
</script>
</body></html>`;

async function main() {
  const dataUrl = "data:text/html;base64," + Buffer.from(PAGE, "utf8").toString("base64");
  const rt = new NativeRuntime(process.env.STEER_URL ?? "http://127.0.0.1:8788", {});
  try {
    await rt.load({ html: "", url: dataUrl, profile: PROFILE, timeout: 30_000, scriptTimeout: 0, skipExtraction: true });
    const ev = await rt.evaluate(
      `JSON.stringify({
        caseA_createElementAppend: window.__caseA === true,
        caseB_innerHTML_shouldBeFalse: window.__caseB === true,
        caseD_insertAdjacentHTML_shouldBeFalse: window.__caseD === true,
        caseE_templateClone_append: window.__caseE_parsed === true,
      })`,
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
