import { runFidelityProbe } from "./_shared/steer-probe.mts";

const probe = String.raw`
  const serializeObject = (value) => {
    if (value == null) return null;
    const proto = Object.getPrototypeOf(value);
    return {
      tag: Object.prototype.toString.call(value),
      ctor: value.constructor?.name ?? null,
      ownKeys: Object.getOwnPropertyNames(value).sort(),
      protoKeys: proto ? Object.getOwnPropertyNames(proto).sort() : [],
    };
  };
  const wco = navigator.windowControlsOverlay;
  return {
    xr: { type: typeof navigator.xr, value: serializeObject(navigator.xr) },
    presentation: { type: typeof navigator.presentation, value: serializeObject(navigator.presentation) },
    login: { type: typeof navigator.login, value: serializeObject(navigator.login) },
    virtualKeyboard: {
      type: typeof navigator.virtualKeyboard,
      value: serializeObject(navigator.virtualKeyboard),
      overlaysContent: navigator.virtualKeyboard?.overlaysContent,
      boundingRectTag: navigator.virtualKeyboard?.boundingRect ? Object.prototype.toString.call(navigator.virtualKeyboard.boundingRect) : null,
      showType: typeof navigator.virtualKeyboard?.show,
      hideType: typeof navigator.virtualKeyboard?.hide,
    },
    ink: { type: typeof navigator.ink, value: serializeObject(navigator.ink) },
    windowControlsOverlay: {
      type: typeof wco,
      value: serializeObject(wco),
      visible: wco?.visible,
      titlebarRectTag: wco?.getTitlebarAreaRect ? Object.prototype.toString.call(wco.getTitlebarAreaRect()) : null,
    },
  };
`;

await runFidelityProbe({
  label: "navigator",
  body: probe,
  timeoutMs: 45_000,
});
