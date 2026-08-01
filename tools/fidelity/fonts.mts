import { runFidelityProbe } from "./_shared/steer-probe.mts";

const probe = String.raw`
  const face = new FontFace("Debug Sans", "local(\"Helvetica\")", { weight: "400", style: "normal" });
  const before = document.fonts.size;
  document.fonts.add(face);
  const loaded = await face.load();
  const loadedFonts = await document.fonts.load("1rem \"Debug Sans\"");
  return {
    face: {
      tag: Object.prototype.toString.call(face),
      family: face.family,
      ownKeys: Object.getOwnPropertyNames(face).sort(),
      protoKeys: Object.getOwnPropertyNames(Object.getPrototypeOf(face)).sort(),
      status: face.status,
      loadedType: typeof face.loaded?.then,
      loadType: typeof face.load,
    },
    fontSet: {
      tag: Object.prototype.toString.call(document.fonts),
      ownKeys: Object.getOwnPropertyNames(document.fonts).sort(),
      protoKeys: Object.getOwnPropertyNames(Object.getPrototypeOf(document.fonts)).sort(),
      checkHelvetica: document.fonts.check("12px Helvetica"),
      checkFake: document.fonts.check("12px \"Definitely Not A Real Font\""),
      status: document.fonts.status,
      size: document.fonts.size,
      before,
      loadingEventType: "onloading" in document.fonts ? typeof document.fonts.onloading : "absent",
      loadingDoneEventType: "onloadingdone" in document.fonts ? typeof document.fonts.onloadingdone : "absent",
      loadingErrorEventType: "onloadingerror" in document.fonts ? typeof document.fonts.onloadingerror : "absent",
      readyTag: Object.prototype.toString.call(await document.fonts.ready),
      loadedFamily: loaded.family,
      loadedFontsCount: loadedFonts.length,
      hasFace: document.fonts.has(face),
      iterCount: Array.from(document.fonts.values()).length,
      entryPairsMatch: Array.from(document.fonts.entries()).every(([left, right]) => left === right),
    },
  };
`;

await runFidelityProbe({
  label: "fonts",
  body: probe,
  timeoutMs: 45_000,
});
