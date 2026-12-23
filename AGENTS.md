# Agents

Follow the [shared instructions of frantss/oss](https://source.tanstack.com/@frantss/oss/blob/main/AGENTS.md) first. In a monorepo checkout they are at `../AGENTS.md`, with the standards in `../standards/`.

## This repository

- Bun is pinned in `.bun-version`, and runs formatting (`bun fmt`), linting (`bun lint`), type checks (`bun check`) and tests.
- `bun run verify` is the full gate, and the release workflow runs it. The script names follow the shared tooling standard.
- `scripts/web.ts` generates `src/report/report-assets.generated.ts` from `src/web`. `check:types` and `test` run it first; run it yourself after changing `src/web`.
