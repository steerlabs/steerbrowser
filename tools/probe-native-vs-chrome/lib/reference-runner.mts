import { spawn } from "node:child_process";

import type { Probe, SetupAction } from "./types.mts";

const OPENSTEER_BIN = process.env.OPENSTEER_BIN ?? "opensteer";

interface ReferenceCollectInput {
  url: string;
  postNavigateWaitMs: number;
  setup: SetupAction[];
  postSetupWaitMs: number;
  /** Each probe is reduced to a "kind" + payload before being sent to Python. */
  probes: Record<string, ReferenceProbeInput>;
  /** If true, enable Network domain so cookies + network log are populated. */
  enableNetwork: boolean;
}

type ReferenceProbeInput =
  | { kind: "js"; expression: string }
  | { kind: "cookies"; urlMatch?: string }
  | { kind: "network"; urlMatch?: string; nativePath?: string }
  | { kind: "noop" };

export interface ReferenceCollectOutput {
  url: string;
  title: string;
  probes: Record<string, unknown>;
  durationMs: number;
}

/**
 * Translate a Probe into the input shape Python understands.
 * Native-only probes (e.g., 'shape', or observation/extraction without referenceJs) become 'noop' on the reference side.
 */
export function probeToReferenceInput(probe: Probe): ReferenceProbeInput {
  const source = probe.source ?? "evaluate";
  if (source === "shape") return { kind: "noop" };
  if (source === "cookies") {
    return { kind: "cookies", urlMatch: probe.networkUrlMatch };
  }
  if (source === "network") {
    return { kind: "network", urlMatch: probe.networkUrlMatch, nativePath: probe.nativePath };
  }
  const js = probe.referenceJs ?? probe.expression;
  if (!js) {
    // observation/extraction probe with no reference JS is a native-only contract test — skip on reference side.
    if (source === "observation" || source === "extraction") return { kind: "noop" };
    throw new Error(`probe missing expression/referenceJs: ${probe.description}`);
  }
  return { kind: "js", expression: js };
}

const PYTHON_TEMPLATE = `
import json, sys, time, traceback
INPUT = json.loads(sys.argv[-1])

_OS_TAB_MARKER = "🟢 "

def _strip_opensteer_marker(v):
    # opensteer mutates document.title to prepend "🟢 " on the active tab.
    # Strip that artifact from string results so probes can compare cleanly.
    if isinstance(v, str) and v.startswith(_OS_TAB_MARKER):
        return v[len(_OS_TAB_MARKER):]
    return v

def js_safe(expr):
    try:
        return _strip_opensteer_marker(js(expr))
    except Exception as exc:
        return {"__error": str(exc)}

def cdp_safe(method, **params):
    try:
        return cdp(method, **params)
    except Exception as exc:
        return {"__error": str(exc)}

def key_descriptor(key):
    if key == "Tab":
        return {"key": "Tab", "code": "Tab", "windowsVirtualKeyCode": 9, "nativeVirtualKeyCode": 9}
    if key == "Enter":
        return {"key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13, "nativeVirtualKeyCode": 13}
    if key in (" ", "Space"):
        return {"key": " ", "code": "Space", "windowsVirtualKeyCode": 32, "nativeVirtualKeyCode": 32, "text": " ", "unmodifiedText": " "}
    if isinstance(key, str) and len(key) == 1:
        upper = key.upper()
        return {
            "key": key,
            "code": "Key" + upper if upper.isalpha() else key,
            "windowsVirtualKeyCode": ord(upper),
            "nativeVirtualKeyCode": ord(upper),
            "text": key,
            "unmodifiedText": key,
        }
    return {"key": str(key), "code": str(key), "windowsVirtualKeyCode": 0, "nativeVirtualKeyCode": 0}

def press_key_dom(key):
    desc = key_descriptor(key)
    expr = """
(() => {
  const key = %s;
  const code = %s;
  const el = document.activeElement || document.body || document.documentElement;
  if (!el) return false;
  const dispatchKey = (type) => el.dispatchEvent(new KeyboardEvent(type, {
    bubbles: true,
    cancelable: true,
    key,
    code,
  }));
  const keydownAllowed = dispatchKey("keydown");
  if (keydownAllowed && (key === "Tab" || code === "Tab")) {
    const focusables = Array.from(document.querySelectorAll("[tabindex]"))
      .filter((node) => !node.disabled && node.tabIndex >= 0)
      .sort((a, b) => (a.tabIndex || 0) - (b.tabIndex || 0));
    const index = focusables.indexOf(el);
    const next = focusables[(index + 1) %% focusables.length] || focusables[0];
    if (next) next.focus();
  }
  dispatchKey("keypress");
  dispatchKey("keyup");
  return true;
})()
""" % (json.dumps(desc.get("key")), json.dumps(desc.get("code")))
    js_safe(expr)

def normalize_cookies_list(cookies):
    # Match native shape: list of "name=value" strings
    out = []
    for c in cookies or []:
        if isinstance(c, dict) and "name" in c and "value" in c:
            out.append(f"{c['name']}={c['value']}")
        elif isinstance(c, str):
            out.append(c)
    return out

started = time.time()
result = {"probes": {}}

try:
    if INPUT.get("enableNetwork"):
        cdp_safe("Network.enable")
    goto_url(INPUT["url"])
    wait_for_load(timeout=20.0)
    if INPUT.get("postNavigateWaitMs"):
        time.sleep(INPUT["postNavigateWaitMs"] / 1000.0)

    for action in INPUT.get("setup", []):
        kind = action.get("type")
        if kind == "wait":
            time.sleep(action["ms"] / 1000.0)
        elif kind == "evaluateRef" or kind == "evaluateBoth":
            js_safe(action["expression"])
        elif kind == "evaluateNative":
            pass
        elif kind == "click":
            js_safe(f"document.querySelector({json.dumps(action['selector'])})?.click()")
        elif kind == "fill":
            sel = action["selector"]; val = action["value"]
            js_safe(
                "(() => { const el = document.querySelector(" + json.dumps(sel) + "); if (!el) return false;"
                " el.focus(); el.value = " + json.dumps(val) + ";"
                " el.dispatchEvent(new Event('input', {bubbles:true}));"
                " el.dispatchEvent(new Event('change', {bubbles:true}));"
                " return true; })()"
            )
        elif kind == "type":
            sel = action["selector"]; val = action["value"]
            js_safe(f"document.querySelector({json.dumps(sel)})?.focus()")
            type_text(val)
        elif kind == "select":
            sel = action["selector"]; val = action["value"]
            js_safe(
                "(() => { const el = document.querySelector(" + json.dumps(sel) + "); if (!el) return false;"
                " el.value = " + json.dumps(val) + ";"
                " el.dispatchEvent(new Event('change', {bubbles:true}));"
                " return el.value === " + json.dumps(val) + "; })()"
            )
        elif kind == "check":
            js_safe(
                "(() => { const el = document.querySelector(" + json.dumps(action['selector']) + "); if (!el) return null;"
                " el.checked = true; el.dispatchEvent(new Event('input', {bubbles:true}));"
                " el.dispatchEvent(new Event('change', {bubbles:true})); return el.checked; })()"
            )
        elif kind == "uncheck":
            js_safe(
                "(() => { const el = document.querySelector(" + json.dumps(action['selector']) + "); if (!el) return null;"
                " el.checked = false; el.dispatchEvent(new Event('input', {bubbles:true}));"
                " el.dispatchEvent(new Event('change', {bubbles:true})); return el.checked; })()"
            )
        elif kind == "submit":
            js_safe(
                "(() => { const el = document.querySelector(" + json.dumps(action['selector']) + "); const form = el?.closest('form') || el; form?.submit?.(); return form != null; })()"
            )
        elif kind == "press":
            if action.get("selector"):
                js_safe(f"document.querySelector({json.dumps(action['selector'])})?.focus()")
            press_key_dom(action["key"])
        elif kind == "focus":
            js_safe(
                "(() => { const el = document.querySelector(" + json.dumps(action["selector"]) + ");"
                " if (!el) return false; el.focus();"
                " el.dispatchEvent(new FocusEvent('focus', {bubbles:false, cancelable:false}));"
                " return document.activeElement === el; })()"
            )
        elif kind == "blur":
            js_safe(f"document.querySelector({json.dumps(action['selector'])})?.blur()")
        elif kind == "hover":
            js_safe(
                "(() => { const el = document.querySelector(" + json.dumps(action['selector']) + "); if (!el) return false;"
                " const ev = (t) => el.dispatchEvent(new MouseEvent(t, {bubbles:true, cancelable:true}));"
                " ev('mouseover'); ev('mouseenter'); ev('pointerover'); return true; })()"
            )
        elif kind == "scroll":
            x = action.get("x"); y = action.get("y"); dx = action.get("dx", 0); dy = action.get("dy", 0)
            sel = action.get("selector")
            if sel:
                js_safe(
                    "(() => { const el = document.querySelector(" + json.dumps(sel) + ");"
                    " if (!el) return false; el.scrollBy({left: " + json.dumps(dx or 0) + ", top: " + json.dumps(dy or 0) + ", behavior: 'instant'}); return true; })()"
                )
            elif x is not None or y is not None:
                js_safe(f"window.scrollTo({{left: {x or 0}, top: {y or 0}, behavior: 'instant'}}); true")
            else:
                js_safe(f"window.scrollBy({{left: {dx}, top: {dy}, behavior: 'instant'}}); true")

    if INPUT.get("postSetupWaitMs"):
        time.sleep(INPUT["postSetupWaitMs"] / 1000.0)

    info = page_info()
    if isinstance(info, dict):
        result["url"] = info.get("url")
        result["title"] = info.get("title")
    else:
        result["url"] = None
        result["title"] = None

    for name, probe in INPUT.get("probes", {}).items():
        kind = probe.get("kind")
        if kind == "js":
            result["probes"][name] = js_safe(probe["expression"])
        elif kind == "cookies":
            cookies = cdp_safe("Network.getAllCookies")
            if isinstance(cookies, dict) and "__error" in cookies:
                result["probes"][name] = cookies
            else:
                items = (cookies or {}).get("cookies", []) if isinstance(cookies, dict) else []
                strs = normalize_cookies_list(items)
                if probe.get("urlMatch"):
                    strs = [s for s in strs if probe["urlMatch"] in s]
                result["probes"][name] = sorted(strs)
        elif kind == "network":
            # We can't reliably aggregate network log via CDP without buffering events from start.
            # Provide a minimal view: navigate URL is in the log, and the count of resources is approximated by performance.getEntries.
            result["probes"][name] = js_safe(
                "JSON.stringify(performance.getEntriesByType('resource').map(e => ({url: e.name, type: e.initiatorType, status: 200})))"
            )
        elif kind == "noop":
            result["probes"][name] = None
        else:
            result["probes"][name] = {"__error": "unknown probe kind " + str(kind)}

    result["durationMs"] = int((time.time() - started) * 1000)
    print("__OS_RESULT_BEGIN__")
    print(json.dumps(result))
    print("__OS_RESULT_END__")
except Exception:
    traceback.print_exc()
    sys.exit(1)
`;

export async function runReference(input: ReferenceCollectInput): Promise<ReferenceCollectOutput> {
  return await new Promise<ReferenceCollectOutput>((resolveRun, rejectRun) => {
    const child = spawn(OPENSTEER_BIN, ["-c", PYTHON_TEMPLATE, JSON.stringify(input)], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const MAX_BYTES = 50 * 1024 * 1024;
    let done = false;

    const finish = (err: Error | null, value?: ReferenceCollectOutput) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) rejectRun(err);
      else resolveRun(value!);
    };

    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
      finish(new Error(`opensteer reference run timed out after 120s`));
    }, 120_000);

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes <= MAX_BYTES) stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes <= MAX_BYTES) stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => finish(err));
    child.on("close", (code) => {
      if (code !== 0) {
        const tail = (stderr || stdout).trim().slice(-2000);
        finish(new Error(`opensteer reference run failed (exit ${code}): ${tail}`));
        return;
      }
      const begin = stdout.indexOf("__OS_RESULT_BEGIN__");
      const end = stdout.indexOf("__OS_RESULT_END__");
      if (begin < 0 || end < 0) {
        finish(new Error(`Could not find result markers in opensteer output. tail: ${stdout.slice(-1000)}`));
        return;
      }
      const json = stdout.slice(begin + "__OS_RESULT_BEGIN__".length, end).trim();
      try {
        finish(null, JSON.parse(json) as ReferenceCollectOutput);
      } catch (e) {
        finish(new Error(`Failed to parse reference output: ${(e as Error).message}; tail: ${json.slice(-500)}`));
      }
    });
  });
}
