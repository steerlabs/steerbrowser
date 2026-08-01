/**
 * Direct happy-dom probe to understand attribute entity decoding.
 */
import { GlobalWindow } from "happy-dom";

const window = new GlobalWindow({ url: "https://example.com/" });
const doc = window.document;
doc.open();
doc.write(`<!doctype html><html><body><a id="a" href="?x=1&amp;y=2">link</a><div data-amp="a&amp;b" data-quot="x&quot;y" data-lt="x&lt;y">d</div></body></html>`);
doc.close();

const a = doc.getElementById("a");
const d = doc.querySelector("div");

console.log("a.getAttribute('href') =", JSON.stringify(a?.getAttribute("href")));
console.log("a.href =", JSON.stringify((a as any)?.href));

console.log("d.getAttribute('data-amp') =", JSON.stringify(d?.getAttribute("data-amp")));
console.log("d.getAttribute('data-quot') =", JSON.stringify(d?.getAttribute("data-quot")));
console.log("d.getAttribute('data-lt') =", JSON.stringify(d?.getAttribute("data-lt")));

console.log("\nattrs.toString():", a?.outerHTML);
