import { buildWebReport } from "./web";

export async function buildBinary(outfile = "dist/aegeus"): Promise<void> {
  await buildWebReport();
  const result = await Bun.build({
    entrypoints: ["src/cli/main.ts"],
    target: "bun",
    tsconfig: "tsconfig.base.json",
    minify: true,
    compile: { outfile, aot: true },
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
}

if (import.meta.main) await buildBinary();
