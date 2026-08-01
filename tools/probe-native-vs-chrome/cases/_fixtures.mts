import { startFixtures, type FixturesServerHandle, type FixtureRoute } from "../lib/fixtures-server.mts";

/**
 * Hermetic HTML fixtures. Each fixture is a focused page that exercises one
 * aspect of browser behaviour we want to validate. Pages are intentionally
 * small and deterministic — no external resources, no network flakiness.
 */
const FIXTURES: FixtureRoute[] = [
  {
    path: "/static.html",
    body: `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Static Fixture</title>
<meta name="description" content="static-fixture description">
<meta name="generator" content="probe-fixture v1">
</head><body>
<h1 id="hero">Welcome</h1>
<p class="lead">A simple page used for parity probes.</p>
<p>Second paragraph with a <a href="/destination" id="link-1">link</a> and a <a href="https://example.org/abs">link two</a>.</p>
<ul id="list"><li>one</li><li>two</li><li>three</li></ul>
<button id="btn">Click me</button>
<div data-flag="false">flag</div>
</body></html>`,
  },
  {
    path: "/destination",
    body: `<!doctype html><html><head><title>Destination</title></head><body><h1>Destination Reached</h1></body></html>`,
  },

  {
    path: "/forms.html",
    body: `<!doctype html>
<html><head><meta charset="utf-8"><title>Form Fixture</title></head><body>
<form id="form" action="/submit" method="post">
  <input id="text" name="text" type="text" placeholder="text">
  <input id="email" name="email" type="email">
  <input id="tel" name="tel" type="tel">
  <input id="number" name="number" type="number" min="0" max="100">
  <input id="time" name="time" type="time">
  <input id="date" name="date" type="date">
  <input id="search" name="search" type="search">
  <input id="url" name="url" type="url">
  <input id="password" name="password" type="password">
  <input id="hidden" name="hidden" type="hidden" value="hide-me">
  <input id="range" name="range" type="range" min="0" max="100" value="42">

  <input id="cb-a" name="cb" type="checkbox" value="a">
  <input id="cb-b" name="cb" type="checkbox" value="b" checked>
  <input id="cb-c" name="cb" type="checkbox" value="c">

  <input id="r-a" name="r" type="radio" value="a">
  <input id="r-b" name="r" type="radio" value="b">
  <input id="r-c" name="r" type="radio" value="c" checked>

  <select id="select" name="select">
    <option value="one">One</option>
    <option value="two" selected>Two</option>
    <option value="three">Three</option>
  </select>

  <select id="multi" name="multi" multiple>
    <option value="x">X</option>
    <option value="y">Y</option>
    <option value="z">Z</option>
  </select>

  <textarea id="ta" name="ta" rows="3" cols="20">default</textarea>

  <button type="submit" id="submit">Submit</button>
</form>
<output id="out"></output>
<script>
  document.getElementById('form').addEventListener('input', (e) => {
    const el = e.target;
    if (el && el.id) {
      document.getElementById('out').textContent =
        (el.id || '') + ':' + (el.value !== undefined ? el.value : el.checked);
    }
  });
</script>
</body></html>`,
  },

  {
    path: "/httpbin-forms-post.html",
    body: `<!doctype html>
<html>
  <head><meta charset="utf-8"><title>HTTPBin Form Fixture</title></head>
  <body>
  <form method="post" action="/post">
   <p><label>Customer name: <input name="custname"></label></p>
   <p><label>Telephone: <input type="tel" name="custtel"></label></p>
   <p><label>E-mail address: <input type="email" name="custemail"></label></p>
   <fieldset>
    <legend> Pizza Size </legend>
    <p><label> <input type="radio" name="size" value="small"> Small </label></p>
    <p><label> <input type="radio" name="size" value="medium"> Medium </label></p>
    <p><label> <input type="radio" name="size" value="large"> Large </label></p>
   </fieldset>
   <fieldset>
    <legend> Pizza Toppings </legend>
    <p><label> <input type="checkbox" name="topping" value="bacon"> Bacon </label></p>
    <p><label> <input type="checkbox" name="topping" value="cheese"> Extra Cheese </label></p>
    <p><label> <input type="checkbox" name="topping" value="onion"> Onion </label></p>
    <p><label> <input type="checkbox" name="topping" value="mushroom"> Mushroom </label></p>
   </fieldset>
   <p><label>Preferred delivery time: <input type="time" min="11:00" max="21:00" step="900" name="delivery"></label></p>
   <p><label>Delivery instructions: <textarea name="comments"></textarea></label></p>
   <p><button>Submit order</button></p>
  </form>
  </body>
</html>`,
  },

  {
    path: "/keyboard.html",
    body: `<!doctype html>
<html><head><meta charset="utf-8"><title>Keyboard</title></head><body>
<input id="a" tabindex="1">
<input id="b" tabindex="2">
<input id="c" tabindex="3">
<button id="d" tabindex="4">D</button>
<output id="trace"></output>
<script>
  const trace = document.getElementById('trace');
  const log = (msg) => { trace.textContent = (trace.textContent ? trace.textContent + '|' : '') + msg; };
  for (const el of document.querySelectorAll('[tabindex]')) {
    el.addEventListener('focus', () => log('focus:' + el.id));
    el.addEventListener('keydown', (e) => log('kd:' + el.id + ':' + e.key));
  }
</script>
</body></html>`,
  },

  {
    path: "/shadow.html",
    body: `<!doctype html>
<html><head><meta charset="utf-8"><title>Shadow</title></head><body>
<div id="host"></div>
<script>
  const host = document.getElementById('host');
  const root = host.attachShadow({mode:'open'});
  root.innerHTML = '<div id="inside">shadow content</div><button id="sbtn">Inside</button>';
</script>
</body></html>`,
  },

  {
    path: "/iframe-host.html",
    body: `<!doctype html>
<html><head><meta charset="utf-8"><title>Iframe Host</title></head><body>
<h1>Host</h1>
<iframe id="frame" src="/iframe-child.html" width="300" height="200"></iframe>
</body></html>`,
  },
  {
    path: "/iframe-child.html",
    body: `<!doctype html>
<html><head><meta charset="utf-8"><title>Child Frame</title></head><body>
<h2>I am the child</h2>
<a id="cta" href="https://example.org/inside">inside link</a>
</body></html>`,
  },

  {
    path: "/large-dom.html",
    body: (() => {
      const rows = Array.from({ length: 500 }, (_, i) =>
        `<tr><td>${i}</td><td>row-${i}</td><td>${i % 2 === 0 ? "even" : "odd"}</td><td><a href="/r/${i}">go</a></td></tr>`,
      ).join("");
      return `<!doctype html><html><head><meta charset="utf-8"><title>Large DOM</title></head><body>
<table id="t"><thead><tr><th>n</th><th>label</th><th>parity</th><th>link</th></tr></thead>
<tbody>${rows}</tbody></table>
</body></html>`;
    })(),
  },

  {
    path: "/dynamic.html",
    body: `<!doctype html>
<html><head><meta charset="utf-8"><title>Dynamic</title></head><body>
<div id="root">empty</div>
<script>
  setTimeout(() => {
    const root = document.getElementById('root');
    root.innerHTML = '';
    for (let i = 0; i < 10; i++) {
      const li = document.createElement('div');
      li.className = 'late';
      li.textContent = 'late-' + i;
      root.appendChild(li);
    }
    document.body.dataset.ready = '1';
  }, 100);
</script>
</body></html>`,
  },

  // Cookie-set fixture for storage parity. Sets a cookie via Set-Cookie header.
  {
    path: "/set-cookie.html",
    body: `<!doctype html><html><body>cookie set</body></html>`,
    headers: { "set-cookie": "fixture_cookie=hello-world; Path=/; SameSite=Lax" },
  },
];

let SHARED: FixturesServerHandle | null = null;

export async function startFixturesServer(): Promise<FixturesServerHandle> {
  if (SHARED) return SHARED;
  SHARED = await startFixtures(FIXTURES);
  return SHARED;
}

export function fixtures(): FixturesServerHandle {
  if (!SHARED) throw new Error("Fixtures server not started yet");
  return SHARED;
}
