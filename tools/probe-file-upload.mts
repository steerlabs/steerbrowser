/**
 * Diagnose file upload action and __uploadReport result.
 */
import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { readFile } from "node:fs/promises";

const profile = getDefaultProfile();
const html = await readFile("src/__tests__/fixtures/file-upload.html", "utf-8");

const runtime = new PageRuntime();
await runtime.load({
  html,
  url: "https://fixtures.local/file-upload.html",
  profile,
  timeout: 5000,
});

const result = await runtime.render({
  scriptTimeout: 0,
  action: {
    type: "upload",
    selector: "#single-upload",
    files: [{ name: "photo.png", content: "aGVsbG8=", mimeType: "image/png", lastModified: 1700000000000 }],
  },
  evaluation: {
    expression: `
      // Multi-path FormData identity check
      const ownDesc = Object.getOwnPropertyDescriptor(globalThis, "FormData");
      const FD = globalThis.FormData;
      const proto = FD.prototype;
      const wproto = window.FormData.prototype;
      return {
        sandboxFDIsHappyDom: FD === window.FormData,
        FDIdMatch: FD === ownDesc?.value,
        protoIdMatch: proto === wproto,
        protoSymbols: Object.getOwnPropertySymbols(proto).map(s => s.description),
        wprotoSymbols: Object.getOwnPropertySymbols(wproto).map(s => s.description),
        // Get the toString of FormData
        FDToString: FD.toString().slice(0, 200),
      };
    `,
  },
});

console.log(JSON.stringify((result as any).evaluationResult, null, 2));
await runtime.close();
