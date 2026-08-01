import {
  DEFAULT_CAPTURE_PATH,
  DEFAULT_RESPONSE_HTML_PATH,
  captureYelpFromOracle,
} from "./_yelp-runtime-common.mts";

const force = process.argv.includes("--force");
const capture = await captureYelpFromOracle({
  capturePath: DEFAULT_CAPTURE_PATH,
  responseHtmlPath: DEFAULT_RESPONSE_HTML_PATH,
  force,
});

console.log(JSON.stringify({
  capturePath: DEFAULT_CAPTURE_PATH,
  responseHtmlPath: DEFAULT_RESPONSE_HTML_PATH,
  elapsedMs: capture.elapsedMs,
  finalUrl: capture.finalUrl,
  title: capture.title,
  responseStatus: capture.responseStatus,
  responseHtmlLength: capture.responseHtmlLength,
  bodyTextLength: capture.bodyTextLength,
  markers: capture.markers,
}, null, 2));
