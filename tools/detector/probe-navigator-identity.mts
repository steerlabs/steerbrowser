/**
 * Probe-navigator-identity.mts
 *
 * Read the constant navigator-identity fields (productSub, product,
 * vendor, vendorSub, appCodeName, appName, appVersion, webdriver) that
 * any DataDome-shape JS check reads to compare against Chrome-146
 * expected values. These are fixed per-browser constants — any drift
 * from Chrome's values is a deterministic bot tell.
 *
 * Also probes two surfaces that came up in the verify oracle:
 *   - document.createElement.length (Chrome: 1; we were at 2)
 *   - Object.prototype.toString.call(navigator)
 *   - hasOwnProperty consistency of the above props on navigator vs proto
 */
import { evalInSteer } from '../fidelity/_shared/steer-probe.mts';

const probeBody = `
  const nav = navigator;
  const NavProto = Object.getPrototypeOf(nav);
  const navKeys = ["appCodeName","appName","appVersion","product","productSub","vendor","vendorSub","platform","userAgent","webdriver","cookieEnabled","onLine","doNotTrack"];
  const out = {};
  for (const k of navKeys) {
    try { out[k] = nav[k]; } catch (e) { out[k] = '<err:' + e.message + '>'; }
  }
  out.toStringTag = Object.prototype.toString.call(nav);
  out.hasOwnProps = Object.getOwnPropertyNames(nav);
  out.protoHasProductSub = "productSub" in NavProto;
  out.instanceHasProductSub = Object.prototype.hasOwnProperty.call(nav, "productSub");
  out.createElementLength = document.createElement.length;
  out.createElementName = document.createElement.name;
  try {
    out.createElementSrc = Function.prototype.toString.call(document.createElement);
  } catch (e) { out.createElementSrc = '<err:' + e.message + '>'; }
  return out;
`;

const result = await evalInSteer<any>({
  label: 'navigator-identity-probe',
  body: `return (() => { ${probeBody} })();`,
  timeoutMs: 20_000,
});
console.log(JSON.stringify(result, null, 2));
process.exit(0);
