import { defineConfig } from "vite-plus";

export default defineConfig({
  fmt: {
    printWidth: 80,
    ignorePatterns: ["src/report/report-assets.generated.ts"],
  },
  lint: {
    ignorePatterns: ["src/report/report-assets.generated.ts"],
    options: { typeAware: true, typeCheck: true },
  },
});
