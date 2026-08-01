/**
 * Direct probe of <select> selectedIndex behavior.
 */
import { GlobalWindow } from "happy-dom";

const w = new GlobalWindow({ url: "https://example.com/" });
const d = w.document;
d.open();
d.write(`<!doctype html><html><body>
<select id="s1"><option>A</option><option>B</option><option selected>C</option></select>
<select id="s2"><option>X</option><option selected>Y</option></select>
<select id="s3"><option>P</option><option>Q</option></select>
</body></html>`);
d.close();

const cases = ["s1", "s2", "s3"];
for (const id of cases) {
  const sel: any = d.getElementById(id);
  const options = Array.from(sel?.options ?? []) as any[];
  console.log(`#${id}:`);
  console.log(`  options.length = ${options.length}`);
  console.log(`  selectedIndex = ${sel?.selectedIndex}`);
  console.log(`  value = ${JSON.stringify(sel?.value)}`);
  for (let i = 0; i < options.length; i++) {
    const o = options[i];
    console.log(`  options[${i}] text=${JSON.stringify(o?.text)} selected=${o?.selected} hasAttr=${o?.hasAttribute?.("selected") ?? "?"} defaultSelected=${o?.defaultSelected}`);
  }
}
