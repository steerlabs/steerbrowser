/**
 * Script-heavy test: a page with inline scripts that mutate the DOM.
 * Ensures the agent-native fast path still observes script effects.
 */
import { PageRuntime } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const html = `<!doctype html>
<html><body>
  <h1 id="title">Initial</h1>
  <ul id="list"></ul>
  <input id="email" type="email" value="">
  <script>
    document.querySelector("#title").textContent = "Mutated by inline script";
    const list = document.querySelector("#list");
    for (let i = 0; i < 10; i++) {
      const li = document.createElement("li");
      li.textContent = "Item " + i;
      list.appendChild(li);
    }
    document.querySelector("#email").value = "set-by-script@example.com";
  </script>
</body></html>`;

async function main() {
  const profile = selectProfile(0);
  const runtime = new PageRuntime();
  const t = Date.now();
  await runtime.load({
    html, url: "https://x.com/", profile, cookieJar: new CookieJar(),
    timeout: 30_000, scriptTimeout: 30_000, responseHeaders: {},
    skipExtraction: true,
  });
  console.log(`load (skipExtraction): ${Date.now() - t} ms`);

  const result = await runtime.render({
    scriptTimeout: 0,
    evaluation: {
      expression: `return JSON.stringify({
        title: document.querySelector("#title").textContent,
        listCount: document.querySelectorAll("#list li").length,
        email: document.querySelector("#email").value,
      })`,
      timeout: 5000,
    },
    skipExtraction: true,
  });
  console.log(`evaluate result: ${result.evaluationResult}`);

  const obs = await runtime.render({ scriptTimeout: 0 });
  console.log(`text length: ${obs.text.length}`);
  console.log(`text preview: ${obs.text.slice(0, 120)}...`);
  console.log(`interactables: ${obs.interactables.length}`);

  await runtime.close();
}

main().catch(err => {console.error(err); process.exit(1);});
