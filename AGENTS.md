# Agents

Follow the [shared instructions of frantss/oss](https://source.tanstack.com/@frantss/oss/blob/main/AGENTS.md) first. In a monorepo checkout they are at `../AGENTS.md`, with the standards in `../standards/`.

## This repository

- pnpm manages packages (pinned in `packageManager`) and Vite+ (`vp`, configured in `vite.config.ts`) runs formatting, linting, type checks and tests. Bun is pinned in `.bun-version` and remains the runtime of the app: `build` and `scripts/npm/*` compile the binaries with it, and `test` runs vitest under Bun (`bun --bun vp test run`) because the source uses `Bun.*` and `bun:sqlite`.
- `pnpm run verify` is the full gate, and the release workflow runs it. The script names follow the shared tooling standard.
- `site/` is the marketing site (Solid + TanStack Start, deployed to Cloudflare static assets). It is a pnpm workspace package that builds with the catalog's `vite`; run it with `pnpm run site:dev` and `pnpm run site:build`. `check:types` also type checks it and `verify` builds it. `prototype/` is a preserved standalone study that `vp fmt` skips.
- Tests import from `vite-plus/test` and use `import.meta.dirname`; `.sql` imports are served as text by a plugin in `vite.config.ts`, as Bun does.
- `scripts/web.ts` generates `src/report/report-assets.generated.ts` from `src/web`. `check:types` and `test` run it first; run it yourself after changing `src/web`.
