import { runFidelityProbe } from "../_shared/steer-probe.mts";

const probe = String.raw`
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

  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl");
  if (!gl) return null;

  const debug = gl.getExtension("WEBGL_debug_renderer_info");
  const parameterNames = [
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

  const parameters = {};
  for (const name of parameterNames) {
    const constant = gl[name];
    if (typeof constant !== "number") continue;
    parameters[name] = serialize(gl.getParameter(constant));
  }

  return {
    supportedExtensions: gl.getSupportedExtensions?.() ?? [],
    parameters,
    unmaskedVendor: debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : null,
    unmaskedRenderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null,
  };
`;

await runFidelityProbe({
  label: "webgl-renderer",
  body: probe,
  timeoutMs: 45_000,
});
