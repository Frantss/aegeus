# Agents

Follow the [shared instructions of frantss/oss](https://source.tanstack.com/@frantss/oss/blob/main/AGENTS.md) first. In a monorepo checkout they are at `../AGENTS.md`, with the standards in `../standards/`.

## This repository

- pnpm manages packages (pinned in `packageManager`) and Vite+ (`vp`, configured in `vite.config.ts`) runs formatting, linting, type checks and tests. Bun is pinned in `.bun-version` and remains the runtime of the app: `build` and `scripts/npm/*` compile the binaries with it, and `test` runs vitest under Bun (`bun --bun vp test run`) because the source uses `Bun.*` and `bun:sqlite`.
- `pnpm run verify` is the full gate, and the release workflow runs it. The script names follow the shared tooling standard.
- Tests import from `vite-plus/test` and use `import.meta.dirname`; `.sql` imports are served as text by a plugin in `vite.config.ts`, as Bun does.
- `scripts/web.ts` generates `src/report/report-assets.generated.ts` from `src/web`. `check:types` and `test` run it first; run it yourself after changing `src/web`.
