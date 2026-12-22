# Cold execution handoff — b86e79c

Status: local baseline `b86e79c` (`perf: reuse pinned revisions in history queries`) is in the checkout; only untracked `reports/` and `research_notes/` exist. Keep this note untracked and private databases, profiles, exports and benchmark paths out of Git. No app edits, commits, pushes or dashboard restarts were made.

## Measured baseline

On the read-only private benchmark checkout `$HOME/development/guildara-frontend`, pinned at `aad189409156d2ac658e90d1384338ab97bbf33a`, with Bun 1.5.0 and Git 2.56.1 on macOS arm64, using full PNG report runs (7,174 commits, 220 snapshots, 6 workers):

- **Cold clean mean: 82.15 s** over two fresh-database runs (83.32 s, 80.98 s), down from the prior **171.31 s** (−89.16 s, −52.0%).
- **Warm clean mean: 5.35 s** over three runs (5.18 s, 5.17 s, 5.70 s), versus prior 12.31 s. The third warm pair ran near 5.7 s for both binaries, so treat small warm deltas as drift.
- Trace2 cold counts: 24,591 Git commands versus prior 74,189; **24,135 blame** and 9 `rev-parse` (down from 49,607), plus 219 `diff` and 226 `ls-tree`.
- In the isolated phase-timer run, the blame path phase was **74.01 s inclusive** (90.9% of the 81.44 s report): worker-pool wall 73.69 s with 24,135 blame processes. Single-path `putBlame` transactions cost 20.93 s synchronously inside that wall, not in addition to it. Other cold costs: diff 2.68 s, `blobsAt` 2.29 s, output 1.13 s, datasets 0.24 s.
- Warm: snapshot diff 2.30 s; duplicate `getBlame` lookups 48,247 calls for 24,135 unique requests (1.34 s); PNG rendering 0.98 s.

An isolated batch-blame candidate is separate, uncommitted work: cold mean 80.15 s (79.11 s, 81.19 s), 2.00 s (2.43%) faster. Batching reduced blame writes from 24,135 transactions to 300 flushes, sync DB time from 20.93 s to 2.33 s, and system CPU by about 8.8 s; warm behaviour was unchanged. 157 tests (21 files) passed; all 22 output sets had six byte-identical PNGs; normalized JSON matched. Do not call it shipped or mix it into the next A/B.

Evidence: `EVID="$HOME/Downloads/theseus-profile-<id>/production-b86e79c"` (private); summary, scripts and logs are there, with raw `.cpuprofile` files under `EVID/cpuprof/`. Never copy evidence into the repository.

## Reproduce and measure

Build and verify from the repository root:

```sh
bun run build          # AOT binary at dist/theseus
bun run verify         # web build, fmt check, lint, bun check, bun test
# Without web build: bun fmt --check && bun lint && bun check --runExternalCode && bun test
```

One clean cold report run (repeat with a new `OUT` and the same `DB` for warm):

```sh
REPO="$HOME/development/guildara-frontend"
REF=aad189409156d2ac658e90d1384338ab97bbf33a
BIN="$PWD/dist/theseus"
RUN=$(mktemp -d); DB="$RUN/theseus.db"; OUT=$(mktemp -d)
/usr/bin/time -l -o "$RUN/time.txt" "$BIN" report "$REPO" \
  --ref "$REF" --workers 6 \
  --exclude '**/*.mts' --exclude '**/.*.cjs' --exclude '**/.*.sh' \
  --format png --output "$OUT" --database "$DB"
```

`report` must come before the repository path. `--database` must be a fresh path for each cold run; reusing it is warm. Keep clean runs profiler-free. For counts only, run a separate fresh-DB invocation with `GIT_TRACE2_EVENT="$RUN/events.jsonl"`; counts are exact, but Trace2 durations omit spawn/exec gaps and are not the timing claim. For parent-only wall sampling, use another fresh-DB run with `BUN_OPTIONS="--cpu-prof --cpu-prof-dir=$PROF"`. CPU profiles have sampling gaps and cold attribution differs sharply between binaries (production looks SQLite-heavy, candidate Git-wait-heavy), so use isolated phase timers for cold attribution. Phase instrumentation was applied only in temporary copies (+0.18% production cold, +0.62% candidate cold); it is not a production build. No microbenchmarks substitute for these end-to-end runs.

Validate every candidate output against the matched originals:

- Set `REF_PNG` and `REF_JSON` to the matched original reference directories. Check SHA-256 of `authors.png`, `cohorts.png`, `dirs.png`, `domains.png`, `exts.png` and `survival.png` against `REF_PNG`; all six must match.
- Export JSON from both modes with `analyze --output`, using the same ref, workers, excludes and database. Run `python3 "$EVID/compare_json.py" "$REF_JSON" "$JSON_OUT" "$EVID/json-diff.txt"` and require `OVERALL: PASS`.

## Next A/B: `--incremental` versus `--porcelain`

Current CLI blame is [`src/git/drivers/cli.ts:338–364`](../src/git/drivers/cli.ts#L338-L364): it runs `git blame --porcelain`, parses header records, and yields them in Git output order. [`src/analysis/history.ts:286–348`](../src/analysis/history.ts#L286-L348) aggregates those groups into `commit -> lineCount` and stores each path. The public [`BlameQuery`](../src/git/driver.ts#L68-L85) and [`Repository.blame`](../src/git/repository.ts#L134-L154) contract includes ordered output. Existing tests cover ordered first-line results and `-w` ([git-cli.test.ts:176–191](../test/git-cli.test.ts#L176-L191)), plus ranges, unusual paths, SHA-256 OIDs, aborts and missing paths ([git-cli.test.ts:124–192](../test/git-cli.test.ts#L124-L192), [revision-reuse.test.ts:160–270](../test/revision-reuse.test.ts#L160-L270)).

Test whether `--incremental` lowers per-process output and parse cost. It emits blame records online in discovery order, not final-line order, so it must not replace the default public ordered path. Add an explicit aggregate-only opt-in for `blamePaths` only, preserving porcelain as the public default, and compare per-path maps exactly with porcelain on the benchmark and fixtures. Cover spaces/tabs in paths, SHA-256, `-w`, line ranges, missing paths, errors and cancellation. If the opt-in cannot preserve the public contract, stop.

Run this as an independent A/B from a clean `b86e79c` base (no batch-blame patch), alternating porcelain and incremental binaries over fresh databases with the exact command above. Use multiple cold pairs, compare means and ranges, and stop if the cold gain is below 3% (about 2.5 s), inconsistent across pairs, or comes with a repeatable warm regression or any parity/test failure. The existing cold range is about 2.3 s, so smaller wins are not proven. If output and parse work are not the bottleneck, or the gain is small, do not add complexity.

Only if the A/B shows child-process startup remains the dominant floor, assess a libgit2 driver. The injectable [`GitConnection`](../src/git/driver.ts#L76-L89) makes that possible, but first verify macOS/AOT packaging, native dependency cost and exact blame parity for ordering, whitespace, path encoding and renames; lacking parity or marginal gain is a stop.

Execution guardrail: the coordinator delegates implementation to DeepSeek Flash; use `commit-a` for the resulting commit. Do not push, restart the dashboard, or commit this handoff or private evidence.
