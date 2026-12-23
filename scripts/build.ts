import { readdirSync } from "node:fs";
import { join } from "node:path";
import {
  findPlatform,
  HOST_KEY,
  type Platform,
  platformKey,
} from "./npm/platforms";
import { buildWebReport } from "./web";

const RESVG_SCOPE = join(import.meta.dir, "..", "node_modules", "@resvg");

/** Keeps the binary to its own platform's native addon when several are installed. */
function otherResvgPackages(platform: Platform): string[] {
  return readdirSync(RESVG_SCOPE)
    .map((name) => `@resvg/${name}`)
    .filter(
      (name) =>
        name.startsWith("@resvg/resvg-js-") && name !== platform.resvgPackage,
    );
}

function compileTarget({ os, cpu }: Platform): Bun.Build.CompileTarget {
  return `bun-${os === "win32" ? "windows" : os}-${cpu}`;
}

/** Builds with `aot` for the host. `aot` cannot cross-compile, so other platforms build without it. */
export async function buildBinary(
  outfile = "dist/aegeus",
  platform: Platform = findPlatform(HOST_KEY),
): Promise<void> {
  await buildWebReport();
  const result = await Bun.build({
    entrypoints: ["src/cli/main.ts"],
    target: "bun",
    tsconfig: "tsconfig.base.json",
    minify: true,
    external: otherResvgPackages(platform),
    compile:
      platformKey(platform) === HOST_KEY
        ? { outfile, aot: true }
        : { outfile, target: compileTarget(platform) },
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
}

if (import.meta.main) await buildBinary();
