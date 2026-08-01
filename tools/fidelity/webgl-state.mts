import { runFidelityProbe } from "./_shared/steer-probe.mts";

const probe = String.raw`
  const serializePrecision = (value) => ({ rangeMin: value?.rangeMin ?? null, rangeMax: value?.rangeMax ?? null, precision: value?.precision ?? null });
  const canvas = document.createElement("canvas");
  canvas.width = 300;
  canvas.height = 150;
  const gl = canvas.getContext("webgl");
  const ext = gl?.getExtension("OES_vertex_array_object");
  const vao = ext?.createVertexArrayOES?.() ?? null;
  if (gl) {
    gl.clearColor(1, 0, 0, 1);
    gl.clearDepth(0.25);
    gl.clearStencil(7);
    gl.viewport(0, 0, 100, 50);
    gl.scissor(1, 2, 3, 4);
    gl.enable(gl.BLEND);
    gl.disable(gl.DITHER);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ZERO);
    gl.blendEquationSeparate(gl.FUNC_SUBTRACT, gl.FUNC_ADD);
    gl.depthFunc(gl.GEQUAL);
    gl.depthMask(false);
    gl.depthRange(0.2, 0.8);
    gl.stencilFunc(gl.NEVER, 9, 0x12345678);
    gl.stencilOp(gl.REPLACE, gl.INCR, gl.DECR_WRAP);
    gl.stencilMask(0x00ff00ff);
    gl.colorMask(true, false, true, false);
    gl.cullFace(gl.FRONT);
    gl.frontFace(gl.CW);
    gl.lineWidth(1);
    gl.polygonOffset(1.5, -2.5);
    gl.sampleCoverage(0.75, true);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 2);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.activeTexture(gl.TEXTURE0 + 3);
  }
  if (ext && vao) ext.bindVertexArrayOES(vao);
  return {
    attrs: gl?.getContextAttributes?.(),
    clearColor: Array.from(gl?.getParameter(gl.COLOR_CLEAR_VALUE) ?? []),
    depthClear: gl?.getParameter(gl.DEPTH_CLEAR_VALUE),
    stencilClear: gl?.getParameter(gl.STENCIL_CLEAR_VALUE),
    viewport: Array.from(gl?.getParameter(gl.VIEWPORT) ?? []),
    scissor: Array.from(gl?.getParameter(gl.SCISSOR_BOX) ?? []),
    blendEnabled: gl?.isEnabled(gl.BLEND),
    ditherEnabled: gl?.isEnabled(gl.DITHER),
    blendSrcRgb: gl?.getParameter(gl.BLEND_SRC_RGB),
    blendDstRgb: gl?.getParameter(gl.BLEND_DST_RGB),
    blendSrcAlpha: gl?.getParameter(gl.BLEND_SRC_ALPHA),
    blendDstAlpha: gl?.getParameter(gl.BLEND_DST_ALPHA),
    blendEqRgb: gl?.getParameter(gl.BLEND_EQUATION_RGB),
    blendEqAlpha: gl?.getParameter(gl.BLEND_EQUATION_ALPHA),
    depthFunc: gl?.getParameter(gl.DEPTH_FUNC),
    depthMask: gl?.getParameter(gl.DEPTH_WRITEMASK),
    depthRange: Array.from(gl?.getParameter(gl.DEPTH_RANGE) ?? []),
    stencilFunc: gl?.getParameter(gl.STENCIL_FUNC),
    stencilRef: gl?.getParameter(gl.STENCIL_REF),
    stencilValueMask: gl?.getParameter(gl.STENCIL_VALUE_MASK),
    stencilFail: gl?.getParameter(gl.STENCIL_FAIL),
    stencilDepthFail: gl?.getParameter(gl.STENCIL_PASS_DEPTH_FAIL),
    stencilDepthPass: gl?.getParameter(gl.STENCIL_PASS_DEPTH_PASS),
    stencilWriteMask: gl?.getParameter(gl.STENCIL_WRITEMASK),
    colorMask: Array.from(gl?.getParameter(gl.COLOR_WRITEMASK) ?? []),
    cullFaceMode: gl?.getParameter(gl.CULL_FACE_MODE),
    frontFace: gl?.getParameter(gl.FRONT_FACE),
    lineWidth: gl?.getParameter(gl.LINE_WIDTH),
    polyFactor: gl?.getParameter(gl.POLYGON_OFFSET_FACTOR),
    polyUnits: gl?.getParameter(gl.POLYGON_OFFSET_UNITS),
    sampleCoverageValue: gl?.getParameter(gl.SAMPLE_COVERAGE_VALUE),
    sampleCoverageInvert: gl?.getParameter(gl.SAMPLE_COVERAGE_INVERT),
    packAlignment: gl?.getParameter(gl.PACK_ALIGNMENT),
    unpackAlignment: gl?.getParameter(gl.UNPACK_ALIGNMENT),
    unpackFlipY: gl?.getParameter(gl.UNPACK_FLIP_Y_WEBGL),
    unpackPremultiply: gl?.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL),
    activeTexture: gl?.getParameter(gl.ACTIVE_TEXTURE),
    redBits: gl?.getParameter(gl.RED_BITS),
    greenBits: gl?.getParameter(gl.GREEN_BITS),
    blueBits: gl?.getParameter(gl.BLUE_BITS),
    alphaBits: gl?.getParameter(gl.ALPHA_BITS),
    depthBits: gl?.getParameter(gl.DEPTH_BITS),
    stencilBits: gl?.getParameter(gl.STENCIL_BITS),
    subpixelBits: gl?.getParameter(gl.SUBPIXEL_BITS),
    sampleBuffers: gl?.getParameter(gl.SAMPLE_BUFFERS),
    samples: gl?.getParameter(gl.SAMPLES),
    implReadType: gl?.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE),
    implReadFormat: gl?.getParameter(gl.IMPLEMENTATION_COLOR_READ_FORMAT),
    precision: {
      fragmentHighFloat: serializePrecision(gl?.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)),
      fragmentHighInt: serializePrecision(gl?.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_INT)),
      vertexHighFloat: serializePrecision(gl?.getShaderPrecisionFormat(gl.VERTEX_SHADER, gl.HIGH_FLOAT)),
      vertexHighInt: serializePrecision(gl?.getShaderPrecisionFormat(gl.VERTEX_SHADER, gl.HIGH_INT)),
    },
    vaoBindingType: ext ? Object.prototype.toString.call(gl?.getParameter(ext.VERTEX_ARRAY_BINDING_OES)) : null,
    vaoIsVertexArray: ext && vao ? ext.isVertexArrayOES(vao) : null,
  };
`;

await runFidelityProbe({
  label: "webgl-state",
  body: probe,
  timeoutMs: 45_000,
});
