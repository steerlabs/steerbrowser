import { evalInSteer } from '../fidelity/_shared/steer-probe.mts';

const probe = `
  const out = {};
  try {
    const err = new Error("test-a");
    out.stackA = err.stack ? err.stack : "<no stack>";
  } catch (e) { out.errA = String(e); }
  try {
    function f1() { return new Error("in-f1"); }
    function f2() { return f1(); }
    function f3() { return f2(); }
    const err = f3();
    out.stackB = err.stack ? err.stack : "<no stack>";
  } catch (e) { out.errB = String(e); }
  try {
    // Error.captureStackTrace — is it present?
    out.hasCaptureStackTrace = typeof Error.captureStackTrace === "function";
    if (out.hasCaptureStackTrace) {
      const o = {};
      Error.captureStackTrace(o, arguments.callee || (() => {}));
      out.capturedStack = o.stack;
    }
  } catch (e) { out.captureErr = String(e); }
  try {
    out.stackTraceLimit = Error.stackTraceLimit;
  } catch (e) { out.limitErr = String(e); }
  try {
    out.errorConstructorString = String(Error);
    out.errorProtoKeys = Object.getOwnPropertyNames(Error.prototype).sort();
  } catch (e) {}
  return out;
`;

const r = await evalInSteer<any>({ label: 'err-stack', body: `return (() => { ${probe} })();`, timeoutMs: 20000 });
console.log(JSON.stringify(r, null, 2));
process.exit(0);
