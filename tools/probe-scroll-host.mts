/**
 * Test scroll directly at host level (no VM).
 */
import { GlobalWindow } from "happy-dom";
import { applyLayoutPatches } from "../src/renderer/layout.js";
import { applyFacade } from "../src/fingerprint/facade.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const profile = getDefaultProfile();
const window: any = new GlobalWindow({ url: "https://x.local/" });
window.document.documentElement.innerHTML = `<body style="margin:0; min-height:2600px;">
<div id="t" style="width:160px;height:120px;">target</div>
<div style="height:2400px;"></div>
</body>`;
applyLayoutPatches(window, profile);
applyFacade(window, profile);

console.log("body.scrollHeight=", window.document.body.scrollHeight);
console.log("documentElement.scrollHeight=", window.document.documentElement.scrollHeight);
console.log("innerHeight=", window.innerHeight);
console.log("scrollY before=", window.scrollY);
console.log("typeof scrollTo=", typeof window.scrollTo);
window.scrollTo(0, 1400);
console.log("scrollY after scrollTo(1400)=", window.scrollY);
console.log("__steerScrollState.y=", window.__steerScrollState?.y);
