# Benchmark sparse Git queries

## What should Theseus use for an extensible and efficient collection layer?

### Takeaway

Use a two-layer collection layer: keep SQLite (`bun:sqlite`) as the canonical, extensible collection store, and build an optional in-memory `Uint32Array` CSR projection from it for hot incidence/co-change analytics. On the measured dataset CSR was 2.3x smaller than the default SQLite schema (0.88 MB vs 2.06 MB; 1.6x smaller than a path-PK SQLite schema at 1.45 MB) and 4-12x faster on co-change queries, but SQLite built the same 36,074 incidence pairs in only 28-31 ms and provides persistence, ad hoc SQL, and schema evolution. If Theseus is only a single-run in-process CLI with fixed analytics, CSR alone is viable; if the collection layer must grow across queries and data types, make SQLite canonical and treat CSR as a verified, versioned projection.

### Cited Findings

#### Reproducible local experiment

**Environment and extraction.** Run on macOS 26.6.2, arm64 Apple M2 Pro, 16 GB RAM, Bun 1.5.0+9749a871a (bundled SQLite 3.51.0), Git 2.56.1, against a private local checkout pinned at commit `aad189409156d2ac658e90d1384338ab97bbf33a` (read-only). Only aggregate measurements are recorded here; no private paths or file contents are included. [Local experiment](#experiment-method-and-reproduction)

```sh
git -C <target> log --first-parent --diff-merges=first-parent \
  --name-only --no-renames -z --format='%x1e%H'
```

- Raw log: 2,431,670 bytes, SHA-256 `37dc421346e6f2acd1f8ff5b1cb1e2179e3f49c2f17072d41c45b0178e480b1d`; warm extraction wall time median 0.14 s over 5 runs (range 0.14-0.15 s; first run 0.71 s). [Local experiment](#experiment-method-and-reproduction)
- Parsed dataset: 3,349 first-parent commits (104 merges), 7,746 unique paths, 36,074 `(commit, path)` incidence pairs, all 36,074 pairs unique; root commit contributes 13 paths; 0 commits with an empty diff. Changed paths per commit: min 1, p50 4, p90 22, p99 115, max 839, mean 10.77. Incidence per path: min 1, p50 3, p90 10, p99 30, max 353, mean 4.66; 1,681 paths occur once, 780 occur at least 10 times, 4 occur at least 100 times. [Local experiment](#experiment-method-and-reproduction)
- Semantics: `--first-parent` follows only first parents through merges and changes the default merge diff to first-parent; `--diff-merges=first-parent` shows the full diff against the first parent only. [Git documentation](https://git-scm.com/docs/git-log) In this checkout, `--first-parent` alone and explicit `--diff-merges=first-parent` both produced 36,074 entries; adding `--no-renames` produced 36,074 entries versus 34,729 with default rename detection, so rename handling changes the incidence graph. [Local experiment](#experiment-method-and-reproduction)

**Construction cost and state size** (median of 5 fresh Bun processes per mode; raw log warm in OS cache; state size excludes Git object storage and OS page cache): [Local experiment](#experiment-method-and-reproduction)

| Stage / state                         | CSR typed arrays |   SQLite in-memory | SQLite file-backed |
| ------------------------------------- | ---------------: | -----------------: | -----------------: |
| Read raw log (`Bun.file().text()`)    |          0.50 ms |            0.46 ms |            0.47 ms |
| Parse to dictionary + incidence pairs |          6.54 ms |            6.56 ms |            6.58 ms |
| Build backend                         |          1.59 ms |           27.89 ms |           30.83 ms |
| — insert / index split                |                — | 21.14 ms / 6.78 ms | 23.44 ms / 7.35 ms |
| Read-only open of existing DB         |                — |                  — |           0.083 ms |
| Logical state size                    |        884,880 B |        2,056,192 B |        2,056,192 B |
| Bytes per incidence pair              |          24.53 B |            57.00 B |            57.00 B |

- CSR state is 4 `Uint32Array`s (offsets and indices in both directions: 332,980 B = 9.23 B/incidence) plus path UTF-8 bytes (520,912 B) and path offsets (30,988 B); JS string/Map overhead is not included in that logical size. [Local experiment](#experiment-method-and-reproduction); typed arrays provide fixed-size binary buffers in the JS runtime. [MDN typed arrays](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Typed_arrays)
- SQLite page breakdown (502 pages x 4,096 B): `changes` 413,696 B, `changes_by_file` 364,544 B, `files` 602,112 B, `sqlite_autoindex_files_1` 671,744 B, schema 4,096 B. The path dictionary plus its UNIQUE autoindex is 62% of total state. [Local experiment](#experiment-method-and-reproduction)
- A single exploratory run of an optimized SQLite schema using `files(path TEXT PRIMARY KEY, id INTEGER NOT NULL) WITHOUT ROWID` (removing the path autoindex; id uniqueness enforced by the builder) reduced SQLite state to 1,454,080 B (355 pages; 40.31 B/incidence; 29% smaller than the default schema) with comparable build and query times; path lookup by primary key returned the expected id for 100 checked paths. [Local experiment](#experiment-method-and-reproduction); clustered `WITHOUT ROWID` tables are documented by [SQLite](https://sqlite.org/withoutrowid.html).
- Rough process `heapUsed` after build was 2.14 MB (CSR), 1.85 MB (SQLite-memory), and 1.81 MB (SQLite-file); RSS was about 19-20 MB in all modes. These are noisy process-level figures dominated by runtime/GC and are not a clean state comparison. [Local experiment](#experiment-method-and-reproduction)

**Query cost** (k=20, results are sorted `(file_id, count)` pairs; SQLite uses prepared statements with covering index `changes_by_file(file_id, commit_id)` and clustered primary key `changes(commit_id, file_id)`; CSR counts co-changed files on the fly from the reverse incidence CSR; median of 5 fresh-process runs): [Local experiment](#experiment-method-and-reproduction)

| Workload (k=20)                                |          CSR median | SQLite in-memory median | SQLite file median |                      CSR advantage |
| ---------------------------------------------- | ------------------: | ----------------------: | -----------------: | ---------------------------------: |
| Hot file (incidence 353), one query            |            0.341 ms |                1.625 ms |           1.444 ms |                           4.2-4.8x |
| Median-incidence file (incidence 3), one query |             2.87 µs |                 26.5 µs |            33.4 µs |                          9.2-11.7x |
| Batch of 128 uniform files, per batch          |            1.979 ms |                11.21 ms |           11.09 ms |                               5.6x |
| Same batch, per file average                   |             15.5 µs |                 87.6 µs |            86.6 µs |                               5.6x |
| Cold first hot query after build/open          | 1.54 ms (0.93-1.58) |                 1.67 ms |            1.53 ms | roughly equal; includes JIT warmup |
| Cold first 128-file batch                      |             2.57 ms |                11.27 ms |           11.12 ms |                           4.3-4.4x |

- Sample: hot file = highest incidence (353); median file = middle of the 7,746 files sorted by incidence (incidence 3); batch = 128 files drawn deterministically with mulberry32 seed `0x5eed1234` without replacement from path-sorted file IDs (batch incidence sum 617 of 36,074; 1.65% of files, 1.71% of incidence). [Local experiment](#experiment-method-and-reproduction)
- SQLite `EXPLAIN QUERY PLAN` showed `SEARCH c1 USING COVERING INDEX changes_by_file (file_id=?)`, `SEARCH c2 USING PRIMARY KEY (commit_id=?)`, then `USE TEMP B-TREE FOR GROUP BY` and `USE TEMP B-TREE FOR ORDER BY`. [Local experiment](#experiment-method-and-reproduction); `EXPLAIN QUERY PLAN` reports the chosen plan as documented by [SQLite](https://sqlite.org/eqp.html).
- SQLite file-backed build used `PRAGMA journal_mode = OFF` and `synchronous = OFF` for bulk load (an optimistic build-cost figure; not a durability benchmark). Bun's SQLite documentation recommends WAL for most applications and `synchronous = NORMAL` for faster commits; `bun:sqlite` provides synchronous prepared statements, transactions, and `.serialize()/.deserialize()` to/from `Uint8Array`. [Bun SQLite documentation](https://bun.com/docs/runtime/sqlite)

**Bun native AOT check.** Bun 1.5 documents `bun compile` as shorthand for `bun build --compile --aot`, an experimental ahead-of-time mode whose executable runs without a JIT; the docs also provide `--no-aot` for JIT executables and `--trim` to remove unused Bun APIs. [Bun AOT documentation](https://bun.com/docs/compiler/aot); standalone executables bundle the Bun runtime and built-in APIs. [Bun executables documentation](https://bun.com/docs/compiler/executables) In this experiment `bun compile` succeeded on the benchmark script (including `bun:sqlite` and typed arrays) and produced a working arm64 binary; 3 runs per binary gave: [Local experiment](#experiment-method-and-reproduction)

| Build/run mode                  | Build time |             Binary size | CSR hot warm | CSR batch 128 | CSR cold hot | SQLite-file hot warm | SQLite-file batch 128 | SQLite-file cold hot |
| ------------------------------- | ---------: | ----------------------: | -----------: | ------------: | -----------: | -------------------: | --------------------: | -------------------: |
| `bun run` (5 runs)              |          — |                       — |     0.341 ms |      1.979 ms |      1.54 ms |             1.444 ms |              11.09 ms |              1.53 ms |
| `bun compile --no-aot` (3 runs) |     0.05 s | 139,496,658 B (133 MiB) |     0.342 ms |      1.986 ms |     1.622 ms |             1.442 ms |              11.03 ms |              1.55 ms |
| `bun compile` / AOT (3 runs)    |     0.23 s | 55,268,962 B (52.7 MiB) |     0.389 ms |      2.172 ms |     0.451 ms |             1.439 ms |              10.93 ms |              1.54 ms |
| `bun compile --trim` (1 run)    |     0.21 s | 36,775,570 B (35.1 MiB) |    0.3895 ms |      2.208 ms | not reported |                    — |                     — |                    — |

- AOT reduced cold first-query latency for CSR (0.451 ms vs 1.62 ms JIT binary; about 3.6x) and matched SQLite warm throughput, but warm CSR throughput was slightly lower (0.389 ms vs 0.342 ms hot; 2.17 ms vs 1.99 ms batch). This is consistent with the documented trade-off that untyped code can run slower under AOT than under a JIT. [Bun AOT documentation](https://bun.com/docs/compiler/aot); [Local experiment](#experiment-method-and-reproduction)
- The AOT binary includes the Bun runtime, so its 52.7 MiB size is not a measurement of application code size; the docs note that AOT build takes longer and builds only for the current platform. [Bun AOT documentation](https://bun.com/docs/compiler/aot); [Bun executables documentation](https://bun.com/docs/compiler/executables)

#### Plausible collection-layer options

- **Approach A — SQLite-only canonical store.** Store commits, files, and incidence (and future metadata tables) in SQLite; expose prepared queries and indexes. Verification: cross-check counts/results against raw Git, run `PRAGMA integrity_check`, inspect `EXPLAIN QUERY PLAN`, and test schema migrations. Risks: higher state and co-change latency (2.06 MB default / 1.45 MB optimized; 1.4-1.6 ms hot query; 11 ms per 128-file batch), temp B-trees for grouping/ordering, and bulk-load pragmas trade durability for speed. Mitigate with the path-PK `WITHOUT ROWID` schema, WAL/`synchronous=NORMAL` for production writes, and caching only hot analytics. [Local experiment](#experiment-method-and-reproduction); [Bun SQLite documentation](https://bun.com/docs/runtime/sqlite)
- **Approach B — Typed-array CSR-only store.** Keep incidence in four `Uint32Array`s plus a path dictionary and compute analytics on the fly. Verification: compare against independent raw-log counts and a second implementation, checksum results, and property-test CSR offsets/indices. Risks: fixed schema and query code, no persistence or ad hoc SQL, path dictionary overhead is outside the array bytes, and each analytic needs its own traversal; hot-query cost scales with the sum of changed files across the target file's commits and a full sort of touched co-files. Mitigate by encapsulating builders per analytic, adding partial top-k selection or cached results, and serializing the arrays/dictionary if persistence is needed. [Local experiment](#experiment-method-and-reproduction)
- **Approach C — Hybrid (recommended).** Make SQLite the canonical store and build a versioned CSR projection from SQLite rows for hot incidence/co-change analytics. Verification: exact parity between the projection and SQL results on a deterministic sample plus hot/median files (the method used here), checksums, and rebuild tests. Risks: duplicate state (~0.88 MB extra), cache invalidation/version skew, and two code paths; mitigate with one projection builder keyed by commit/ref and schema version, and parity checks in tests/CI. [Local experiment](#experiment-method-and-reproduction)
- **Rejected as default: full materialized co-change adjacency.** One exploratory run enumerated 1,114,104 unique unordered co-change pairs (2,228,208 directed edges) into a sorted adjacency CSR: 17,856,652 B (495 B/incidence), 234 ms build (84 ms pair enumeration + 150 ms adjacency build), and ~0.31 µs hot top-20 lookup. Because large commits create many unique pairs, full materialization costs about 20x the incidence CSR state; reserve it for bounded top-k edges or on-demand caching. [Local experiment](#experiment-method-and-reproduction)

### Inferences

- The dominant end-to-end cost here is Git log extraction (~140 ms warm), not either local store (~7 ms parse plus 1.6 ms CSR or ~28-31 ms SQLite); both options are small enough for interactive use at this scale. [Local experiment](#experiment-method-and-reproduction)
- CSR is the better fit for repeated, batched, read-only analytics where the set of questions is known; SQLite is the better fit for an extensible collection layer that needs persistence, joins, and ad hoc exploration. The hybrid gives both at a modest extra ~0.88 MB, provided the projection is versioned and parity-checked. [Local experiment](#experiment-method-and-reproduction)
- For Theseus specifically, rename semantics, root-commit inclusion, merge diff policy, and path identity must be explicit in the collection schema before choosing storage; the 36,074 vs 34,729 entry difference shows that rename detection alone changes the graph. [Local experiment](#experiment-method-and-reproduction); [Git documentation](https://git-scm.com/docs/git-log)
- AOT is viable in Bun 1.5 for this workload and helps cold start, but it is experimental and did not improve warm CSR throughput on this untyped script; do not adopt it as a performance claim without per-workload measurement. [Bun AOT documentation](https://bun.com/docs/compiler/aot); [Local experiment](#experiment-method-and-reproduction)

### Gaps

- One repository at one commit on one machine; no large-repository (>100k commits), monorepo, or multi-repository scaling test, and no cross-platform AOT test. [Local experiment](#experiment-method-and-reproduction)
- Timed queries resolve by integer file ID; path-to-ID resolution cost (JS Map vs SQLite path lookup) and result formatting are excluded. SQLite durability with WAL/default `synchronous` and concurrent readers/writers were not measured. [Local experiment](#experiment-method-and-reproduction)
- The batch sample is 128 of 7,746 files (1.65% of files, 1.71% of incidence), not a full census; hot and median files are deterministic but not statistically weighted. [Local experiment](#experiment-method-and-reproduction)
- The materialized adjacency measurement is a single exploratory run without full cross-implementation verification; treat its timing as indicative only. [Local experiment](#experiment-method-and-reproduction)
- No public benchmark of this exact Git-incidence/co-change workload was found; the quantitative evidence is this local experiment, while public sources are used only for tool semantics and documented capabilities. [Git documentation](https://git-scm.com/docs/git-log); [Bun SQLite documentation](https://bun.com/docs/runtime/sqlite); [Bun AOT documentation](https://bun.com/docs/compiler/aot)

---

## What are the limits, cost and verification method for plausible options?

### Takeaway

Limits are driven by incidence count, path-dictionary representation, and commit fan-out: CSR state is ~9.2 B/incidence for arrays (~24.5 B with paths), SQLite is ~57 B/incidence in the default schema (~40.3 B with path-PK `WITHOUT ROWID`), and full co-change materialization is ~495 B/incidence because large commits generate 1.11M unique pairs. SQLite's indexed join is 4-12x slower than CSR here, while CSR pays fixed-schema and on-the-fly aggregation costs; AOT is experimental and mainly helps cold start. Verification should combine raw-Git count checks, exact dual-implementation comparison on a seeded sample plus hot/median cases, SQLite integrity/query-plan checks, and fresh-process repeated timings.

### Cited Findings

#### Cost and limit measurements

- **State and construction.** For 36,074 incidence pairs, CSR typed arrays are 332,980 B (9.23 B/incidence) and 884,880 B with path dictionary/offsets (24.53 B/incidence); default SQLite is 2,056,192 B (57.00 B/incidence), with 62% spent on the path table plus its UNIQUE autoindex; optimized path-PK SQLite is 1,454,080 B (40.31 B/incidence). Build medians: CSR 1.59 ms; SQLite-memory 27.89 ms; SQLite-file 30.83 ms. [Local experiment](#experiment-method-and-reproduction)
- **Query scaling.** CSR hot-file query is 0.341 ms vs SQLite 1.44-1.62 ms; median-incidence file 2.87 µs vs 26.5-33.4 µs; 128-file batch 1.979 ms vs 11.09-11.21 ms. SQLite uses a covering index plus primary-key lookup, then temp B-trees for GROUP BY and ORDER BY; CSR scans all commits touching the file, then all files in those commits, and sorts all touched co-files for top-20. [Local experiment](#experiment-method-and-reproduction); [SQLite EXPLAIN QUERY PLAN](https://sqlite.org/eqp.html)
- **Large-commit effect.** Maximum changed paths in one commit is 839 (p99 115); total unordered co-change pair occurrences are 1,572,878, of which 1,114,104 are unique (71%). Materializing all of them costs 17.86 MB and 234 ms build for ~0.31 µs hot top-20 lookup in one exploratory run. [Local experiment](#experiment-method-and-reproduction)
- **AOT limits.** AOT build was fast here (0.23 s, 52.7 MiB binary; `--trim` 35.1 MiB in 0.21 s) and reduced CSR cold hot query from 1.62 ms (JIT binary) to 0.451 ms, but warm CSR query was 0.389 ms vs 0.342 ms and batch 2.17 ms vs 1.99 ms; SQLite-file warm queries were nearly unchanged (1.439 ms hot, 10.93 ms batch). Docs label AOT experimental and note untyped code may run slower and builds target only the host platform. [Local experiment](#experiment-method-and-reproduction); [Bun AOT documentation](https://bun.com/docs/compiler/aot)
- **SQLite schema choice.** Replacing the rowid `files` table with `files(path TEXT PRIMARY KEY, id INTEGER NOT NULL) WITHOUT ROWID` saved 602,112 B (29%) with similar build/query cost; this is the documented clustered-index `WITHOUT ROWID` optimization. [Local experiment](#experiment-method-and-reproduction); [SQLite WITHOUT ROWID](https://sqlite.org/withoutrowid.html)
- **Verification checks executed.** Independent `git rev-list --count --first-parent` = 3,349; `--merges` count = 104; raw-log unique paths = 7,746; entries = 36,074; `--first-parent` alone vs explicit `--diff-merges=first-parent` both = 36,074; default rename detection = 34,729. SQLite `count(*)` = 7,746 files and 36,074 changes; `PRAGMA integrity_check` = `ok`. [Local experiment](#experiment-method-and-reproduction)
- **Cross-implementation verification.** For 130 files (128 seeded uniform sample + hot + median), CSR and SQLite full co-change maps matched exactly across 41,291 rows and top-20 results matched across 2,448 rows, with 0 mismatches, 0 self-pairs, and 0 empty results; SHA-256 of the result stream was `79746ad7a15232356dab663ae47a5623b938db87981aed1d481838729bb4eeba`. Result checksums were identical across all 5 runs of all three modes and across AOT/JIT binaries. [Local experiment](#experiment-method-and-reproduction)

#### Verification method and reproduction

- **Extraction:** read-only `git log --first-parent --diff-merges=first-parent --name-only --no-renames -z --format='%x1e%H'` at the pinned commit; verify commit count with `git rev-list --count --first-parent`, unique paths with the same log output, and merge count with `rev-list --count --first-parent --merges`. [Local experiment](#experiment-method-and-reproduction); [Git documentation](https://git-scm.com/docs/git-log)
- **Parsing:** split on `0x1e`; OID is before the first NUL; strip one leading newline; split paths on NUL and ignore empty records; sort unique paths into file IDs; emit unique `(commitIndex, fileId)` pairs. [Local experiment](#experiment-method-and-reproduction)
- **CSR:** four `Uint32Array`s: `fileCommitOffsets(F+1)`, `fileCommitIndices(N)`, `commitFileOffsets(C+1)`, `commitFileIndices(N)`, built by degree counting, prefix sums, and cursor fill; query counts co-changed files using an `Int32Array(F)` counter and resets only touched entries, then sorts count desc / id asc and slices k. [Local experiment](#experiment-method-and-reproduction)
- **SQLite:** `files(id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE)`; `changes(commit_id INTEGER NOT NULL, file_id INTEGER NOT NULL, PRIMARY KEY(commit_id, file_id)) WITHOUT ROWID`; `CREATE INDEX changes_by_file ON changes(file_id, commit_id)`; build in one transaction, then create the index. Query joins `changes c1` to `changes c2` on `commit_id`, filters `c1.file_id = ?1 AND c2.file_id <> ?1`, groups by `c2.file_id`, orders by count desc / id asc, and limits `?2`. [Local experiment](#experiment-method-and-reproduction)
- **Timing:** fresh Bun process per mode, 5 runs per mode; `performance.now()`; warmup 50 calls for single-file queries; 5 trials x 300 iterations (hot) or 500 (median); 5 trials x 10 batches of 128 files; cold time is the first query/batch after build or DB open; report median across runs. SQLite prepared statements are compiled before timing; both engines return integer `(file_id, count)` pairs. [Local experiment](#experiment-method-and-reproduction)
- **Verification:** compare full maps (not only top-k) and top-20 between CSR and SQLite on the deterministic 130-file set; check SQLite counts and `integrity_check`; inspect `EXPLAIN QUERY PLAN`; assert identical checksums across modes/runs; inspect page/dbstat sizes and file size. [Local experiment](#experiment-method-and-reproduction); [SQLite dbstat](https://sqlite.org/dbstat.html)
- **AOT:** build with `bun compile <script> --outfile <bin>` (AOT) and `bun compile --no-aot` (JIT binary), run the same workloads in fresh processes 3 times, compare binary sizes/build times and query results; `--trim` was tried once. [Local experiment](#experiment-method-and-reproduction); [Bun AOT documentation](https://bun.com/docs/compiler/aot)

### Inferences

- **Approach A (SQLite-only):** acceptable when persistence, ad hoc SQL, and schema growth dominate; expected cost is ~1.45-2.06 MB state and ~28-31 ms build for this dataset, with ~1.4-1.6 ms hot and ~11 ms/128-file batch queries. Verification is straightforward with SQL parity checks and `integrity_check`, but query latency and temp B-trees are the main risks; mitigate with optimized schema and targeted caching. [Local experiment](#experiment-method-and-reproduction)
- **Approach B (CSR-only):** best latency/state for fixed analytics (0.88 MB, 1.59 ms build, 0.341 ms hot, 2.87 µs median, 1.98 ms batch), but extensibility is a code/schema maintenance risk and dictionary memory is undercounted; mitigate with per-analytic builders, serialization, and parity tests. [Local experiment](#experiment-method-and-reproduction)
- **Approach C (hybrid):** costs about 0.88 MB extra beyond SQLite and adds projection invalidation/parity risk, but gives the SQLite extensibility path and CSR query speed with one shared verification harness; recommend this for Theseus. [Local experiment](#experiment-method-and-reproduction)
- Avoid making full materialized co-change adjacency the default: its 17.9 MB state and 234 ms build are an order of magnitude above incidence storage, driven by large commits (up to 839 paths). [Local experiment](#experiment-method-and-reproduction)

### Gaps

- No measurements across multiple repositories, much larger histories, different merge/rename policies, or line-level survival/blame queries; results should not be generalized beyond this single checkout. [Local experiment](#experiment-method-and-reproduction)
- Path resolution and result rendering were excluded from timed queries; SQLite WAL/default-durability build cost, concurrent access, and memory ceilings were not measured. [Local experiment](#experiment-method-and-reproduction)
- AOT was tested on one macOS arm64 machine with one script; cross-platform behavior, running the binary on a machine without Bun, and AOT with heavier TypeScript typing were not tested. [Bun AOT documentation](https://bun.com/docs/compiler/aot)
- The optimized SQLite schema and materialized adjacency were exploratory single-run checks; only the default schema and CSR received full 5-run and cross-implementation verification. [Local experiment](#experiment-method-and-reproduction)

---

### Experiment method and reproduction

- **Target:** private local checkout at commit `aad189409156d2ac658e90d1384338ab97bbf33a`, opened read-only; all experiment files and databases were created in a temporary directory outside the checkout. No private filenames or file contents appear in this note. [Local experiment](#experiment-method-and-reproduction)
- **Environment:** macOS 26.6.2 arm64 (Apple M2 Pro, 16 GB), Bun 1.5.0+9749a871a, SQLite 3.51.0, Git 2.56.1. [Local experiment](#experiment-method-and-reproduction)
- **Extraction command:** `git -C <target> log --first-parent --diff-merges=first-parent --name-only --no-renames -z --format='%x1e%H'`; raw log 2,431,670 B, SHA-256 `37dc421346e6f2acd1f8ff5b1cb1e2179e3f49c2f17072d41c45b0178e480b1d`; warm wall time median 0.14 s over 5 runs (first 0.71 s). [Local experiment](#experiment-method-and-reproduction)
- **Backends:** (1) CSR with four `Uint32Array`s and on-the-fly co-change aggregation; (2) `bun:sqlite` in-memory; (3) `bun:sqlite` file-backed (bulk-load `journal_mode=OFF`, `synchronous=OFF`, then read-only reopen); plus exploratory optimized `WITHOUT ROWID` path-PK schema and materialized co-change adjacency. [Local experiment](#experiment-method-and-reproduction); [Bun SQLite documentation](https://bun.com/docs/runtime/sqlite); [SQLite WITHOUT ROWID](https://sqlite.org/withoutrowid.html)
- **Sample/timing:** deterministic mulberry32 seed `0x5eed1234` sample of 128 files, plus deterministic hot (max incidence 353) and median (incidence 3) files; k=20; 5 fresh-process runs per main mode; 3 runs for AOT/JIT binaries; `performance.now()`; warmup and medians as described above. [Local experiment](#experiment-method-and-reproduction)
- **Verification:** 130-file full-map/top-20 CSR vs SQLite comparison (41,291 full rows, 2,448 top-20 rows, 0 mismatches, SHA-256 `79746ad7a15232356dab663ae47a5623b938db87981aed1d481838729bb4eeba`), raw-Git count checks (3,349 commits, 104 merges, 7,746 paths, 36,074 entries), SQLite `integrity_check=ok`, `EXPLAIN QUERY PLAN` inspection, and identical result checksums across all runs/modes. [Local experiment](#experiment-method-and-reproduction)
