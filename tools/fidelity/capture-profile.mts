import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createSession } from "./_shared/opensteer.mts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const OUTPUT_DIR = join(__dirname, "..", "..", "reference", "chrome-146-macos", "profile");

function safeExec(command: string, args: string[]): string | null {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

function machineName(): string {
  return safeExec("scutil", ["--get", "ComputerName"])
    ?? safeExec("hostname", [])
    ?? "unknown-machine";
}

function sanitizeFileStem(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[^\w.-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
}

const captureScript = String.raw`
  const serialize = (value) => {
    if (value == null) return value;
    if (ArrayBuffer.isView(value)) return Array.from(value);
    if (Array.isArray(value)) return value.map(serialize);
    if (typeof value === "object") {
      const out = {};
      for (const key of Object.keys(value)) out[key] = serialize(value[key]);
      return out;
    }
    return value;
  };

  const collectWebGL = (kind) => {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext(kind);
    if (!gl) return null;
    const debug = gl.getExtension("WEBGL_debug_renderer_info");
    const knownParameterNames = [
      "VENDOR",
      "RENDERER",
      "VERSION",
      "SHADING_LANGUAGE_VERSION",
      "MAX_TEXTURE_SIZE",
      "MAX_RENDERBUFFER_SIZE",
      "MAX_VIEWPORT_DIMS",
      "MAX_VERTEX_ATTRIBS",
      "MAX_VERTEX_UNIFORM_VECTORS",
      "MAX_VARYING_VECTORS",
      "MAX_COMBINED_TEXTURE_IMAGE_UNITS",
      "MAX_VERTEX_TEXTURE_IMAGE_UNITS",
      "MAX_TEXTURE_IMAGE_UNITS",
      "MAX_FRAGMENT_UNIFORM_VECTORS",
      "MAX_CUBE_MAP_TEXTURE_SIZE",
      "ALIASED_LINE_WIDTH_RANGE",
      "ALIASED_POINT_SIZE_RANGE",
      "SUBPIXEL_BITS",
      "RED_BITS",
      "GREEN_BITS",
      "BLUE_BITS",
      "ALPHA_BITS",
      "DEPTH_BITS",
      "STENCIL_BITS",
      "SAMPLE_BUFFERS",
      "SAMPLES",
      "IMPLEMENTATION_COLOR_READ_TYPE",
      "IMPLEMENTATION_COLOR_READ_FORMAT",
    ];
    const dynamicParameterNames = Object.keys(gl)
      .filter((name) => /^(MAX_|MIN_)/.test(name))
      .sort();
    const parameterNames = [...new Set([...knownParameterNames, ...dynamicParameterNames])];
    const namedParameters = {};
    const numericParameters = {};
    for (const name of parameterNames) {
      const constant = gl[name];
      if (typeof constant !== "number") continue;
      try {
        const value = serialize(gl.getParameter(constant));
        namedParameters[name] = value;
        numericParameters[String(constant)] = value;
      } catch {
        /* skip unsupported constants */
      }
    }
    return {
      kind,
      contextAttributes: serialize(gl.getContextAttributes?.() ?? null),
      supportedExtensions: serialize(gl.getSupportedExtensions?.() ?? []),
      unmaskedVendor: debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : null,
      unmaskedRenderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null,
      namedParameters,
      numericParameters,
    };
  };

  const captureNavigator = async () => {
    const uaData = navigator.userAgentData
      ? {
          brands: serialize(navigator.userAgentData.brands),
          mobile: navigator.userAgentData.mobile,
          platform: navigator.userAgentData.platform,
          highEntropyValues: serialize(
            await navigator.userAgentData.getHighEntropyValues([
              "platformVersion",
              "architecture",
              "bitness",
              "model",
              "uaFullVersion",
              "fullVersionList",
              "wow64",
            ]),
          ),
        }
      : null;
    return {
      userAgent: navigator.userAgent,
      userAgentData: uaData,
      platform: navigator.platform,
      language: navigator.language,
      languages: serialize([...navigator.languages]),
      hardwareConcurrency: navigator.hardwareConcurrency,
      deviceMemory: navigator.deviceMemory ?? null,
      maxTouchPoints: navigator.maxTouchPoints,
      vendor: navigator.vendor,
      webdriver: navigator.webdriver,
      cookieEnabled: navigator.cookieEnabled,
      onLine: navigator.onLine,
      pdfViewerEnabled: navigator.pdfViewerEnabled,
      connection: navigator.connection
        ? {
            effectiveType: navigator.connection.effectiveType ?? null,
            downlink: navigator.connection.downlink ?? null,
            rtt: navigator.connection.rtt ?? null,
            saveData: navigator.connection.saveData ?? null,
            type: navigator.connection.type ?? null,
          }
        : null,
    };
  };

  const captureAudio = () => {
    const ctx = new AudioContext();
    const payload = {
      sampleRate: ctx.sampleRate,
      baseLatency: ctx.baseLatency ?? null,
      outputLatency: ctx.outputLatency ?? null,
      maxChannelCount: ctx.destination.maxChannelCount,
    };
    ctx.close?.().catch?.(() => {});
    return payload;
  };

  return JSON.stringify({
    secureContext: window.isSecureContext,
    location: location.href,
    navigator: await captureNavigator(),
    screen: {
      width: screen.width,
      height: screen.height,
      availWidth: screen.availWidth,
      availHeight: screen.availHeight,
      colorDepth: screen.colorDepth,
      pixelDepth: screen.pixelDepth,
      orientation: screen.orientation
        ? {
            type: screen.orientation.type,
            angle: screen.orientation.angle,
          }
        : null,
    },
    window: {
      devicePixelRatio: window.devicePixelRatio,
      outerWidth: window.outerWidth,
      outerHeight: window.outerHeight,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
    },
    intl: Intl.DateTimeFormat().resolvedOptions(),
    webgl: collectWebGL("webgl"),
    webgl2: collectWebGL("webgl2"),
    audio: captureAudio(),
  });
`;

async function main(): Promise<void> {
  const prettyMachineName = machineName();
  const machineFileStem = sanitizeFileStem(prettyMachineName);
  const outputPath = join(OUTPUT_DIR, `${machineFileStem}.json`);
  mkdirSync(OUTPUT_DIR, { recursive: true });

  const session = createSession("about:blank", {
    headless: false,
    timeoutMs: 120_000,
  });

  try {
    const blankPayload = JSON.parse(String(session.eval(captureScript)));
    session.goto("https://example.com");
    const securePayload = JSON.parse(String(session.eval(captureScript)));
    const output = {
      machineName: prettyMachineName,
      hostName: safeExec("hostname", []),
      capturedAt: new Date().toISOString(),
      chromeExecutable: process.env.OPENSTEER_EXECUTABLE_PATH ?? null,
      phases: {
        aboutBlank: blankPayload,
        secure: securePayload,
      },
      profile: securePayload,
    };
    writeFileSync(outputPath, `${JSON.stringify(output, null, 2)}\n`, "utf8");
    console.log(`Captured Chrome 146 profile to ${outputPath}`);
  } finally {
    session.close();
  }
}

await main();
