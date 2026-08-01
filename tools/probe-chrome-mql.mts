/**
 * Verify what real Chrome returns for the malformed media query
 * `not print and (min-width: 1600px) or (max-width: 900px)` at varying viewports.
 */
import puppeteer from "puppeteer";

const browser = await puppeteer.launch({
  headless: true,
  args: ["--no-sandbox"],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto("about:blank");

  const probe = async () => {
    return await page.evaluate(() => {
      const q = "not print and (min-width: 1600px) or (max-width: 900px)";
      return {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        matches: window.matchMedia(q).matches,
        media: window.matchMedia(q).media,
        // Components
        notPrint: window.matchMedia("not print").matches,
        minWidth1600: window.matchMedia("(min-width: 1600px)").matches,
        maxWidth900: window.matchMedia("(max-width: 900px)").matches,
        notAll: window.matchMedia("not all").matches,
        // Test some parenthesized forms
        groupedA: window.matchMedia(
          "(not (print and (min-width: 1600px))) or (max-width: 900px)",
        ).matches,
        groupedB: window.matchMedia(
          "((not print) and (min-width: 1600px)) or (max-width: 900px)",
        ).matches,
        groupedC: window.matchMedia(
          "(not print) and ((min-width: 1600px) or (max-width: 900px))",
        ).matches,
      };
    });
  };

  const at1440 = await probe();
  console.log("1440x900:", JSON.stringify(at1440, null, 2));

  await page.setViewport({ width: 1200, height: 800 });
  const at1200 = await probe();
  console.log("1200x800:", JSON.stringify(at1200, null, 2));

  await page.setViewport({ width: 800, height: 800 });
  const at800 = await probe();
  console.log("800x800:", JSON.stringify(at800, null, 2));

  await page.setViewport({ width: 1920, height: 1080 });
  const at1920 = await probe();
  console.log("1920x1080:", JSON.stringify(at1920, null, 2));
} finally {
  await browser.close();
}
