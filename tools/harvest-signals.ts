import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateProfile } from "../src/fingerprint/profile-generator.js";
import { harvestSignals } from "../src/fingerprint/harvester.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const OUTPUT_DIR = join(__dirname, "..", "src", "fingerprint", "profiles");
const DEFAULT_COUNT = 1;

function parseCountArgument(): number {
  const args = process.argv.slice(2);
  const index = args.indexOf("--count");
  if (index < 0 || index === args.length - 1) return DEFAULT_COUNT;

  const rawCount = Number(args[index + 1]);
  if (!Number.isInteger(rawCount) || rawCount < 1) return DEFAULT_COUNT;

  return rawCount;
}

async function run(): Promise<void> {
  const count = parseCountArgument();
  await mkdir(OUTPUT_DIR, { recursive: true });

  for (let i = 0; i < count; i++) {
    const raw = await harvestSignals();
    const profile = generateProfile({
      ...raw,
      id: `${raw.platform.toLowerCase().replace(/\W+/g, "-")}-${i}-${Date.now()}`,
    });
    const profilePath = join(OUTPUT_DIR, `${profile.id}.json`);
    await writeFile(profilePath, JSON.stringify(profile, null, 2), "utf8");
    console.log(`Saved ${profile.id}.json`);
  }
}

run().catch((error: any) => {
  console.error("Failed to harvest signatures:", error?.message ?? error);
  process.exit(1);
});
