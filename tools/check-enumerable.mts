import puppeteer from "puppeteer";
import { renderPage } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const EXPR = `(function(){
  var NavProto = Object.getPrototypeOf(navigator);
  var DocProto = Object.getPrototypeOf(document);
  var ScreenProto = Object.getPrototypeOf(screen);
  function analyze(obj) {
    var all = Object.getOwnPropertyNames(obj);
    var enumerable = [];
    var nonEnumerable = [];
    for (var i = 0; i < all.length; i++) {
      var k = all[i];
      var d = Object.getOwnPropertyDescriptor(obj, k);
      if (d && d.enumerable) enumerable.push(k);
      else nonEnumerable.push(k);
    }
    return { total: all.length, enumerable: enumerable.length, nonEnumerable: nonEnumerable.length, enumerableList: enumerable.slice(0, 30) };
  }
  return JSON.stringify({
    nav: analyze(NavProto),
    doc: analyze(DocProto),
    screen: analyze(ScreenProto),
    win: analyze(Object.getPrototypeOf(window)),
  }, null, 2);
})()`;

console.log("=== CHROME HEADED ===");
const b = await puppeteer.launch({ headless: false, args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"] });
const p = await b.newPage();
await p.goto("https://example.com/");
console.log(await p.evaluate(EXPR));
await b.close();

console.log("\n=== OUR STACK ===");
const r = await renderPage({
  html: "<!doctype html><html><body></body></html>",
  url: "https://example.com/",
  profile: getDefaultProfile(),
  cookieJar: new CookieJar(),
  timeout: 20_000,
  scriptTimeout: 5000,
  skipExtraction: true,
  evaluation: { expression: `return ${EXPR}`, timeout: 8000 },
});
console.log((r as any).evaluationResult);
process.exit(0);
