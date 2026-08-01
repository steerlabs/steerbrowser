import { runFidelityProbe } from "./_shared/steer-probe.mts";

const probe = String.raw`
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl");
  const supportedExtensions = gl?.getSupportedExtensions?.() ?? [];
  const extensionProbe = (name) => {
    const ext = gl?.getExtension?.(name);
    if (!ext) return null;
    const proto = Object.getPrototypeOf(ext);
    const protoKeys = proto ? Object.getOwnPropertyNames(proto).sort() : [];
    const ownKeys = Object.getOwnPropertyNames(ext).sort();
    const allKeys = [...new Set([...ownKeys, ...protoKeys])].sort();
    return {
      tag: Object.prototype.toString.call(ext),
      ownKeys,
      protoKeys,
      types: Object.fromEntries(allKeys.map((key) => [key, typeof ext[key]])),
    };
  };

  const extensionSurfaces = {};
  for (const name of supportedExtensions) {
    extensionSurfaces[name] = extensionProbe(name);
  }

  const vaoExt = gl.getExtension("OES_vertex_array_object");
  const vao = vaoExt?.createVertexArrayOES?.();
  if (vaoExt && vao) vaoExt.bindVertexArrayOES(vao);

  const lose = gl.getExtension("WEBGL_lose_context");
  const contextEvents = [];
  canvas.addEventListener("webglcontextlost", (event) => {
    contextEvents.push({
      type: event.type,
      cancelable: event.cancelable,
      defaultPrevented: event.defaultPrevented,
    });
    event.preventDefault();
  });
  canvas.addEventListener("webglcontextrestored", (event) => {
    contextEvents.push({
      type: event.type,
      cancelable: event.cancelable,
      defaultPrevented: event.defaultPrevented,
    });
  });

  lose?.loseContext?.();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const afterLose = { isLost: gl.isContextLost(), error: gl.getError() };
  lose?.restoreContext?.();
  await new Promise((resolve) => setTimeout(resolve, 0));

  return {
    supportedExtensions,
    extensionSurfaces,
    compressedFormats: Array.from(gl.getParameter(gl.COMPRESSED_TEXTURE_FORMATS) ?? []),
    vaoBindingType: vaoExt ? Object.prototype.toString.call(gl.getParameter(vaoExt.VERTEX_ARRAY_BINDING_OES)) : null,
    vaoIsVertexArray: vaoExt && vao ? vaoExt.isVertexArrayOES(vao) : null,
    anisotropyMax: (() => {
      const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
      return aniso ? gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : null;
    })(),
    contextEvents,
    afterLose,
    afterRestore: { isLost: gl.isContextLost(), error: gl.getError() },
  };
`;

await runFidelityProbe({
  label: "webgl-extensions",
  body: probe,
  timeoutMs: 45_000,
});
