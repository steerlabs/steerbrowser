import { runFidelityProbe } from "./_shared/steer-probe.mts";

const probe = String.raw`
  const div = document.createElement("div");
  document.body.appendChild(div);
  const style = getComputedStyle(div);
  return {
    tag: Object.prototype.toString.call(style),
    length: style.length,
    entries: Array.from({ length: style.length }, (_, index) => {
      const name = style.item(index);
      return [name, style.getPropertyValue(name)];
    }),
  };
`;

await runFidelityProbe({
  label: "computed-style",
  body: probe,
  timeoutMs: 45_000,
});
