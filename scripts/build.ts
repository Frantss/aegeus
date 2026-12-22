import reylo from "reylo/esbuild";
import { buildWebReport } from "./web";

await buildWebReport();

const result = await Bun.build({
  entrypoints: ["src/cli/main.ts"],
  target: "bun",
  tsconfig: "tsconfig.base.json",
  plugins: [reylo() as Bun.BunPlugin],
  compile: {
    outfile: "dist/theseus",
    aot: true,
  },
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

export {};
