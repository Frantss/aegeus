import { expect, test } from "bun:test";
import reylo from "reylo/esbuild";

test("the AOT executable runs a Reylo query without the SQL file", async () => {
  await Bun.build({
    entrypoints: ["test/probe.ts"],
    target: "bun",
    tsconfig: "tsconfig.base.json",
    compile: { outfile: "dist/probe", aot: true },
    plugins: [reylo() as Bun.BunPlugin],
  });
  const result = Bun.spawnSync(["./probe"], { cwd: "dist" });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString().trim()).toBe("1");
});
