/**
 * HTML parser fidelity smoke tests. Each case has known WHATWG-spec
 * behavior; we check that the renderer's parsed DOM matches.
 *
 * Reference: https://html.spec.whatwg.org/#parsing
 */
import { renderPage } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getDefaultProfile();

interface ParserCase {
  name: string;
  html: string;
  // Each `expect` is `query => substring or regex that should appear in
  // the rendered serialization, OR a function to evaluate via the live
  // DOM`.
  expect: (rendered: string) => string[];
}

// Each case uses a simple inline-script DOM probe to read the parsed
// state, then sets the result onto the body's data-result attribute so
// we can read it back from the rendered HTML.
function probe(html: string, expr: string): string {
  return `<!DOCTYPE html>${html}<script>document.body.setAttribute("data-result", JSON.stringify(${expr}));</script>`;
}

const cases: ParserCase[] = [
  {
    name: "table foster-parents misnested div before tr",
    html: probe(
      `<table><div id=fostered>X</div><tr><td>cell</td></tr></table>`,
      `({fosteredParent: document.getElementById("fostered")?.parentElement?.tagName, tableExists: !!document.querySelector("table"), rowsInTable: document.querySelector("table")?.rows?.length})`,
    ),
    expect: (r) => {
      const m = r.match(/data-result="([^"]+)"/)?.[1] ?? "{}";
      const v = JSON.parse(m.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
      const errors: string[] = [];
      if (v.fosteredParent !== "BODY") errors.push(`expected fostered <div> parent BODY, got ${v.fosteredParent}`);
      if (v.tableExists !== true) errors.push("expected table to exist");
      if (v.rowsInTable !== 1) errors.push(`expected 1 row in table, got ${v.rowsInTable}`);
      return errors;
    },
  },
  {
    name: "implicit head/body insertion",
    html: probe(
      `<html><div>no head, no body</div></html>`,
      `({headExists: !!document.head, bodyExists: !!document.body, divInBody: document.querySelector("div")?.parentElement?.tagName})`,
    ),
    expect: (r) => {
      const m = r.match(/data-result="([^"]+)"/)?.[1] ?? "{}";
      const v = JSON.parse(m.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
      const errors: string[] = [];
      if (!v.headExists) errors.push("expected head");
      if (!v.bodyExists) errors.push("expected body");
      if (v.divInBody !== "BODY") errors.push(`expected div in BODY, got ${v.divInBody}`);
      return errors;
    },
  },
  {
    name: "<script> content NOT escaped (CDATA-like)",
    html: probe(
      `<script id="payload">var x = "<div>not a real tag</div>";</script>`,
      `({textContent: document.getElementById("payload")?.textContent})`,
    ),
    expect: (r) => {
      const m = r.match(/data-result="([^"]+)"/)?.[1] ?? "{}";
      const v = JSON.parse(m.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
      const errors: string[] = [];
      if (!v.textContent || !v.textContent.includes("<div>not a real tag</div>")) {
        errors.push(`expected raw <div> tag in script content, got "${v.textContent}"`);
      }
      return errors;
    },
  },
  {
    name: "duplicate attribute (first wins per spec)",
    html: probe(
      `<div id="first" id="second">x</div>`,
      `({byFirst: !!document.getElementById("first"), bySecond: !!document.getElementById("second"), divCount: document.querySelectorAll("div").length})`,
    ),
    expect: (r) => {
      const m = r.match(/data-result="([^"]+)"/)?.[1] ?? "{}";
      const v = JSON.parse(m.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
      const errors: string[] = [];
      if (v.byFirst !== true) errors.push("expected getElementById('first') to find the element");
      if (v.bySecond !== false) errors.push("expected getElementById('second') to NOT find — duplicate attr ignored");
      if (v.divCount !== 1) errors.push(`expected 1 div, got ${v.divCount}`);
      return errors;
    },
  },
  {
    name: "<template> content goes into DocumentFragment",
    html: probe(
      `<template id="t"><div class="inner">i</div></template>`,
      `({hasInner: !!document.querySelector(".inner"), templateContent: document.getElementById("t")?.content?.querySelector(".inner")?.tagName})`,
    ),
    expect: (r) => {
      const m = r.match(/data-result="([^"]+)"/)?.[1] ?? "{}";
      const v = JSON.parse(m.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
      const errors: string[] = [];
      if (v.hasInner !== false) errors.push("template content should NOT be in main DOM tree");
      if (v.templateContent !== "DIV") errors.push(`template.content should have inner DIV, got "${v.templateContent}"`);
      return errors;
    },
  },
  {
    name: "<noscript> content NOT parsed when JS enabled",
    html: probe(
      `<noscript><div class="ns-content">hidden</div></noscript>`,
      `({nsExists: !!document.querySelector("noscript"), divExists: !!document.querySelector(".ns-content"), nsTextContent: document.querySelector("noscript")?.textContent?.length})`,
    ),
    expect: (r) => {
      const m = r.match(/data-result="([^"]+)"/)?.[1] ?? "{}";
      const v = JSON.parse(m.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
      const errors: string[] = [];
      if (v.nsExists !== true) errors.push("noscript element should exist");
      // When JS is enabled, <noscript> contents are NOT parsed as DOM —
      // they're stored as text content.
      if (v.divExists === true) errors.push("noscript content should NOT be in main DOM tree when JS enabled");
      if (!v.nsTextContent || v.nsTextContent < 10) errors.push(`noscript text content should be raw HTML, got len=${v.nsTextContent}`);
      return errors;
    },
  },
  {
    name: "<input> is void (no closing tag)",
    html: probe(
      `<form><input name="a"><input name="b"><span>after</span></form>`,
      `({inputCount: document.querySelectorAll("input").length, spanInForm: document.querySelector("span")?.parentElement?.tagName, firstInputClosed: !document.querySelector("input")?.firstChild})`,
    ),
    expect: (r) => {
      const m = r.match(/data-result="([^"]+)"/)?.[1] ?? "{}";
      const v = JSON.parse(m.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
      const errors: string[] = [];
      if (v.inputCount !== 2) errors.push(`expected 2 inputs, got ${v.inputCount}`);
      if (v.spanInForm !== "FORM") errors.push(`expected <span> in FORM, got ${v.spanInForm}`);
      if (v.firstInputClosed !== true) errors.push("inputs should have no children (void elements)");
      return errors;
    },
  },
  {
    name: "form submission button has type='submit' default",
    html: probe(
      `<form><button id="b">click</button></form>`,
      `({buttonType: document.getElementById("b")?.type, buttonForm: document.getElementById("b")?.form?.tagName})`,
    ),
    expect: (r) => {
      const m = r.match(/data-result="([^"]+)"/)?.[1] ?? "{}";
      const v = JSON.parse(m.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
      const errors: string[] = [];
      if (v.buttonType !== "submit") errors.push(`expected button.type === "submit", got "${v.buttonType}"`);
      if (v.buttonForm !== "FORM") errors.push(`expected button.form === <form>, got "${v.buttonForm}"`);
      return errors;
    },
  },
  {
    name: "&amp; entity decoding in attribute",
    html: probe(
      `<a id="link" href="?a=1&amp;b=2">link</a>`,
      `({hrefRaw: document.getElementById("link")?.getAttribute("href"), hrefDecoded: document.getElementById("link")?.href})`,
    ),
    expect: (r) => {
      const m = r.match(/data-result="([^"]+)"/)?.[1] ?? "{}";
      const v = JSON.parse(m.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
      const errors: string[] = [];
      // getAttribute returns the *decoded* string, not the raw HTML
      if (v.hrefRaw !== "?a=1&b=2") errors.push(`expected href getAttribute "?a=1&b=2", got "${v.hrefRaw}"`);
      return errors;
    },
  },
  {
    name: "<select><option> content",
    html: probe(
      `<select id="s"><option>A</option><option>B</option><option selected>C</option></select>`,
      `({optionCount: document.getElementById("s")?.options?.length, selectedIndex: document.getElementById("s")?.selectedIndex, value: document.getElementById("s")?.value})`,
    ),
    expect: (r) => {
      const m = r.match(/data-result="([^"]+)"/)?.[1] ?? "{}";
      const v = JSON.parse(m.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
      const errors: string[] = [];
      if (v.optionCount !== 3) errors.push(`expected 3 options, got ${v.optionCount}`);
      if (v.selectedIndex !== 2) errors.push(`expected selectedIndex 2, got ${v.selectedIndex}`);
      if (v.value !== "C") errors.push(`expected value "C", got "${v.value}"`);
      return errors;
    },
  },
];

async function run() {
  let totalErrors = 0;
  for (const c of cases) {
    try {
      const result = await renderPage({
        html: c.html,
        url: "https://example.com/",
        profile,
        cookieJar: new CookieJar(),
        timeout: 5_000,
        scriptTimeout: 3_000,
      });
      const rendered = (result as any).html ?? "";
      const errors = c.expect(rendered);
      if (errors.length === 0) {
        console.log(`  PASS ${c.name}`);
      } else {
        console.log(`  FAIL ${c.name}`);
        for (const e of errors) console.log(`    - ${e}`);
        totalErrors += errors.length;
      }
    } catch (e: any) {
      console.log(`  ERROR ${c.name}: ${e?.message?.slice(0, 200)}`);
      totalErrors += 1;
    }
  }
  console.log(`\n${totalErrors} total errors across ${cases.length} cases`);
}

await run();
