// @ts-expect-error Source supplies this virtual module when it plans the workflow.
import { defineWorkflow, pullRequest, push, setup } from "@tanstack-source/ci";

const shared = [
  ".source/workflows/**",
  ".bun-version",
  ".gitignore",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.base.json",
  "tsconfig.json",
  "vite.config.ts",
  "scripts/**",
  "src/**",
  "types/**",
  "README.md",
  "LICENSE",
];

export default defineWorkflow("ci", {
  on: [pullRequest({ branches: ["main"] }), push({ branches: ["main"] })],
}).job("verify", {
  size: "small",
  egress: [
    "registry.npmjs.org",
    "github.com",
    "release-assets.githubusercontent.com",
  ],
  steps: [
    setup.bun(),
    setup.pnpm(),
    {
      name: "Audit dependencies",
      run: `pnpm audit &
        advisories=$!
        result=0
        pnpm audit signatures || result=$?
        wait "$advisories" || result=$?
        exit "$result"`,
    },
    { name: "Install", run: "pnpm install --frozen-lockfile" },
    {
      name: "Static checks",
      run: "pnpm run check",
      cache: {
        package: "site",
        inputs: [
          ...shared,
          "lefthook.yml",
          "test/**",
          "AGENTS.md",
          ".github/**",
          "anti-slop/**",
          "prototype/**",
          "reports/**",
          "research_notes/**",
        ],
        outputs: ["src/report/report-assets.generated.ts"],
      },
    },
    {
      name: "CLI tests",
      run: "pnpm run test:built",
      cache: { inputs: [...shared, "test/**"] },
    },
    {
      name: "Validate CLI tarballs",
      run: "pnpm run test:packed",
      cache: { inputs: shared },
    },
  ],
});
