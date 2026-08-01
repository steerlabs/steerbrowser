import { parsePrimitiveCliArgs, runTask2PrimitiveHarness } from "./primitive-dd-shared.mts";

const options = parsePrimitiveCliArgs(process.argv.slice(2));
await runTask2PrimitiveHarness({
  backend: options.backend,
  disableGradient: options.disableGradient,
  disableShadow: options.disableShadow,
  primitive: "radial-gradient",
  iteration: options.iteration,
  outputDir: options.outputDir,
});
