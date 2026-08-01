import { parsePrimitiveCliArgs, runTask2PrimitiveHarness } from "./primitive-dd-shared.mts";

const options = parsePrimitiveCliArgs(process.argv.slice(2));
await runTask2PrimitiveHarness({
  backend: options.backend,
  disableGradient: options.disableGradient,
  disableShadow: options.disableShadow,
  strokeOnly: options.strokeOnly,
  fillOnly: options.fillOnly,
  replayPrefix: options.replayPrefix,
  primitive: "quadratic-stroke",
  iteration: options.iteration,
  outputDir: options.outputDir,
});
