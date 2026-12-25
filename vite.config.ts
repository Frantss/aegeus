import { readFile } from "node:fs/promises";
import { defineConfig } from "vite-plus";

const sqlAsText = {
  name: "sql-as-text",
  enforce: "pre" as const,
  async load(id: string) {
    if (!id.endsWith(".sql")) return null;
    return `export default ${JSON.stringify(await readFile(id, "utf8"))};`;
  },
};

export default defineConfig({
  staged: {
    "*": "vp check --no-error-on-unmatched-pattern --deny-warnings",
  },
  plugins: [sqlAsText],
  fmt: {
    printWidth: 80,
    ignorePatterns: ["src/report/report-assets.generated.ts", "prototype/"],
  },
  lint: {
    ignorePatterns: ["src/report/report-assets.generated.ts"],
    options: { typeAware: true, typeCheck: true },
  },
  test: {
    testTimeout: 20_000,
    include: ["test/**/*.test.ts", "src/**/*.test.ts"],
  },
});
