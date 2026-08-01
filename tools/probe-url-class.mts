import { renderPage } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const result = await renderPage({
  html: "<!doctype html><html><head></head><body></body></html>",
  url: "https://example.com/",
  profile: selectProfile(1),
  cookieJar: new CookieJar(),
  timeout: 20_000,
  scriptTimeout: 5_000,
  skipExtraction: true,
  evaluation: {
    expression: `
      return {
        URL_type: typeof URL,
        URL_name: URL?.name,
        URL_source: URL?.toString().slice(0, 120),
        URL_proto_keys: URL?.prototype ? Object.getOwnPropertyNames(URL.prototype) : null,
        URL_proto_getterCount: URL?.prototype
          ? Object.getOwnPropertyNames(URL.prototype).filter(k => typeof Object.getOwnPropertyDescriptor(URL.prototype, k)?.get === "function").length
          : null,
        Headers_proto_keys: Headers?.prototype ? Object.getOwnPropertyNames(Headers.prototype) : null,
        Request_proto_count: Request?.prototype ? Object.getOwnPropertyNames(Request.prototype).length : null,
        Response_proto_count: Response?.prototype ? Object.getOwnPropertyNames(Response.prototype).length : null,
      };
    `,
    timeout: 10_000,
  },
});
console.log(JSON.stringify((result as any).evaluationResult, null, 2));
process.exit(0);
