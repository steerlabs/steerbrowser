/**
 * Test if React 19 hydrateRoot works in our PageRuntime on a minimal page.
 */
import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const runtime = new PageRuntime();

const html = `<!doctype html>
<html>
<head>
<title>hydrate test</title>
<script type="importmap">{"imports":{"react":"https://s3-media0.fl.yelpcdn.com/assets/srv0/cdn_assets/a7dc08057f54/assets/vendor/react/19.2.4/esm/react.production.min.mjs","react-dom":"https://s3-media0.fl.yelpcdn.com/assets/srv0/cdn_assets/da119f19f837/assets/vendor/react-dom/19.2.4/esm/react-dom.production.min.mjs","react-dom/client":"https://s3-media0.fl.yelpcdn.com/assets/srv0/cdn_assets/d92e3267df3b/assets/vendor/react-dom-client/19.2.4/esm/react-dom-client.production.mjs","react/jsx-runtime":"https://s3-media0.fl.yelpcdn.com/assets/srv0/cdn_assets/f0ebd0789a17/assets/vendor/react-jsx-runtime/19.2.4/esm/react-jsx-runtime.production.mjs"}}</script>
</head>
<body>
<div id="root"><span>Hello from SSR</span></div>
<script type="module">
import React from 'react';
import { hydrateRoot } from 'react-dom/client';
import { jsx } from 'react/jsx-runtime';

function App() {
  React.useEffect(() => {
    window.__effectFired = (window.__effectFired || 0) + 1;
    document.cookie = "test_hydrate_mark=1; path=/";
  });
  return jsx('span', { children: 'Hello from Hydrated' });
}

try {
  hydrateRoot(document.getElementById('root'), jsx(App, {}));
  window.__hydrateCalled = true;
} catch(e) {
  window.__hydrateError = String(e && e.message || e).slice(0,300);
}
</script>
</body>
</html>`;

await runtime.load({
  html,
  url: "https://example.com/test",
  profile, cookieJar: jar,
  timeout: 30_000,
  responseHeaders: { "content-type": "text/html" },
});

const result = await runtime.render({
  scriptTimeout: 30_000,
  evaluation: {
    expression: `
      await new Promise(function(r){ setTimeout(r, 3000); });
      var el = document.getElementById("root");
      var hasFiber = false;
      if (el) {
        for (var key in el) {
          if (key.startsWith("__reactFiber$") || key.startsWith("__reactContainer$")) {
            hasFiber = true;
            break;
          }
        }
      }
      return JSON.stringify({
        hydrateCalled: window.__hydrateCalled,
        hydrateError: window.__hydrateError,
        effectFired: window.__effectFired || 0,
        hasFiber: hasFiber,
        rootText: el ? el.textContent : null,
        rootChildren: el ? el.children.length : -1,
        rootInnerHTML: el ? el.innerHTML.slice(0, 200) : null,
        cookies: (document.cookie || "").slice(0, 200)
      });
    `,
    timeout: 10_000,
  },
});
console.log(result.evaluationResult);
await runtime.close();
process.exit(0);
