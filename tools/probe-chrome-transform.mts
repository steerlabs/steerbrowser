/**
 * Verify what real Chrome returns for getComputedStyle.transform
 * when an element has `transform: translateX(12px)`.
 */
import puppeteer from "puppeteer";

const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage();
  await page.setContent(`
    <!doctype html>
    <html>
      <head>
        <style>
          #fixed {
            transform: translateX(12px);
          }
          #scaled {
            transform: scale(2);
          }
          #combined {
            transform: translateX(12px) rotate(45deg);
          }
          #none {
          }
        </style>
      </head>
      <body>
        <div id="fixed">fixed</div>
        <div id="scaled">scaled</div>
        <div id="combined">combined</div>
        <div id="none">none</div>
      </body>
    </html>
  `);
  const result = await page.evaluate(() => {
    return {
      fixed: getComputedStyle(document.getElementById("fixed")).transform,
      scaled: getComputedStyle(document.getElementById("scaled")).transform,
      combined: getComputedStyle(document.getElementById("combined")).transform,
      none: getComputedStyle(document.getElementById("none")).transform,
    };
  });
  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser.close();
}
