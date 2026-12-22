# Graphs and vectors for Theseus

A graph-and-vector data model improves Git of Theseus's collection layer mainly by increasing what the tool can answer, and only conditionally by speed.

Today the expensive observation—per-snapshot blame rows mapping each file and snapshot to line origins—is folded into final dataset JSON. Survival histories are already retained, but per-file attribution is not. Ancestry, file incidence, survival transitions and coupling cannot be reconstructed from storage, so expensive blame must be rerun.

Keeping those facts as sparse relations makes each analysis derivable and reusable. Speed comes from a typed-array CSR projection for hot co-change queries, not from embedding search. A local Bun 1.5 benchmark measured one isolated co-change query, not end-to-end: a 128-file batch took 1.98 ms in CSR versus 11.1 ms in SQLite, and CSR state was 0.88 MB versus 2.06 MB for default SQLite (2.3x smaller) and 1.45 MB for optimized path-primary-key SQLite (1.6x smaller). Embeddings should remain optional, because Theseus's numeric vectors are exact counts and time series, not semantic similarity.

## Stored sparse facts buy utility beyond the current JSON

The durable model should separate three roles. Relational facts cover commits, parent edges, paths, change incidence and attribution rows mapping a snapshot, path and origin commit to a line count. Exact numeric vectors are per-category counts and survival series derived from those facts.

Embrace graph relationships and depth via edge tables plus recursive CTEs, since SQLite has no native property-graph model or vector index ([SQLite recursive queries](https://www.sqlite.org/lang_with.html#recursive_queries)).

Attribution is the irreducible costly fact: blame maps changed lines to origin commits, so persisting it lets future analyses recompute category series, survival curves and new aggregations without repeating Git blame.

A concrete coupling example shows why incidence storage must stay sparse. If commit events form a Boolean event-by-file matrix `B`, same-commit co-change edges are off-diagonal entries of `BᵀDB`, where `D` carries per-event weights such as an exponential half-life; a commit touching three files creates three pairs, while the largest measured commit touched 839 files and would create 351,121 pairs. Full materialized adjacency reached 1.11 million unique pairs and 17.86 MB, an order of magnitude above incidence state, so incidence should be stored and coupling computed or capped on demand.

Semantics also need explicit selection: in the measured history, disabling rename detection produced 36,074 incidence entries versus 34,729 with default rename detection enabled ([git-log](https://git-scm.com/docs/git-log)).

## Measured split favors SQLite canonical store plus CSR projection

On a private checkout with 3,349 first-parent commits, 7,746 paths and 36,074 incidence pairs, a local benchmark compared typed-array CSR, in-memory SQLite 3.51 and file-backed SQLite under Bun 1.5.0 on an Apple M2 Pro.

CSR used **0.88 MB versus 2.06 MB** for default SQLite (**1.45 MB** after a path-primary-key `WITHOUT ROWID` schema), built in **1.59 ms versus 28–31 ms**, and answered one isolated hot-file co-change query in **0.341 ms versus 1.44–1.62 ms** and a median file in **2.87 µs versus 26.5–33.4 µs**. A seeded 128-file batch took **1.98 ms versus 11.1 ms**.

Exact parity held between CSR and SQL on 130 files across 41,291 full result rows and 2,448 top-20 rows, with zero mismatches. SQLite's plan used a covering index, primary-key lookups and temporary B-trees for grouping and ordering ([SQLite query plans](https://sqlite.org/eqp.html)); CSR counts co-changed files by scanning reverse incidence and sorting touched co-files.

These results cover one isolated co-change query per measurement, not end-to-end work. Timed queries resolved integer IDs and excluded path lookup and formatting, and Git extraction dominates end-to-end cost (~140 ms warm).

The limits are significant. This was one checkout on one machine; SQLite bulk load used non-durable pragmas; and the fully materialized adjacency was a single exploratory run. No large-history, multi-repository, concurrent-writer or cross-platform test exists, so these numbers demonstrate a local advantage, not a universal one.

Bun's AOT build helped cold start (**0.451 ms versus 1.62 ms**) but slightly slowed warm CSR queries. Representative AOT timings:

| Workload (AOT)         | SQLite file |      CSR |
| ---------------------- | ----------: | -------: |
| Single hot file (warm) |    1.439 ms | 0.389 ms |
| Batch of 128 files     |    10.93 ms |  2.17 ms |

AOT remains documented as experimental ([Bun AOT](https://bun.com/docs/compiler/aot)).

## Libraries offer components, not a free combined engine

SQLite through `bun:sqlite` plus Reylo already fits Theseus's tested AOT path. Reylo supplies typed SQL with SQLite drivers including Bun, while SQLite supplies transactions, indexes, JSON and recursive queries ([Reylo](https://github.com/reylosql/reylo); [Bun SQLite](https://bun.com/docs/runtime/sqlite)).

Neither supplies native graph traversal or vector search. `sqlite-vec` is pre-1.0 with ANN features still alpha and needs a custom SQLite build on stock macOS because Bun cannot load extensions into Apple's SQLite ([sqlite-vec](https://github.com/asg017/sqlite-vec); [Bun SQLite](https://bun.com/docs/runtime/sqlite)).

DuckDB has strong analytical SQL, but its vector extension is experimental and its graph syntax depends on a community extension ([DuckDB VSS](https://duckdb.org/docs/2.0/core_extensions/vss); [DuckDB graph queries](https://duckdb.org/docs/2.0/guides/sql_features/graph_queries)).

LadybugDB is an active MIT embedded graph-and-vector engine, but requires a native addon linked to OpenSSL and an extension server ([LadybugDB](https://github.com/LadybugDB/ladybug)).

Kùzu is archived, Cozo is stale, Raphtory is GPL-3.0 with Python/Rust interfaces only, PGlite+pgvector is untested here under AOT, and GraphBLAS is a native C library with no maintained npm package ([Kùzu](https://github.com/kuzudb/kuzu); [Cozo](https://github.com/cozodb/cozo); [Raphtory](https://github.com/Pometry/Raphtory); [GraphBLAS](https://github.com/DrTimothyAldenDavis/GraphBLAS)).

Graphology and Math.js are in-process helpers without persistence. Apache Arrow offers columnar interchange but not sparse algebra, with default 32-bit offsets and experimental sparse tensors ([Arrow format](https://arrow.apache.org/docs/format/Columnar.html); [Arrow sparse tensors](https://arrow.apache.org/docs/cpp/api/tensor.html)).

Exact numeric vectors therefore belong in the core schema; embedding stores such as pgvector or sqlite-vec are justified only by a concrete semantic-search requirement and measured recall target.

## Recommend a typed relational store with versioned projections

Make SQLite plus Reylo the canonical collection layer: schema-versioned tables for commits, parent edges, paths, change events and attribution rows, with analysis options stored alongside facts.

Derive existing datasets and graph traversals from these tables using recursive SQL, and build a versioned in-memory CSR projection for hot incidence and co-change queries. Keep exact numeric series as typed arrays or narrow columns, preserve an Arrow-compatible schema as an optional export, and isolate embeddings behind an adapter. Defer GraphBLAS until matrix algebra is a measured bottleneck.

This gives utility through durable, queryable facts and future survival or coupling analyses, and speed through the CSR projection, at the cost of roughly **0.88 MB duplicate state**, projection invalidation and two verified code paths. Projection invalidation depends not only on schema version and repository tip, but also on analysis options and query scope. Mitigate that with one projection builder keyed by schema version, repository tip, options and scope, plus parity tests in continuous integration.

## Validate with parity and timing on one repository first

The smallest validation step deserves a concrete pass condition. Persist facts for one representative repository in the path-primary-key SQLite schema, derive the current datasets from storage, then build the CSR projection for co-change and compare both engines against the existing parity fixture and brute-force counts.

Run this on a deterministic sample plus the hottest and median files; require exact result parity, `PRAGMA integrity_check` success, expected query plans, and recorded state, build and query times under both `bun run` and an isolated AOT binary. If parity holds and gains match the measured workload, adopt the hybrid model; add Arrow, GraphBLAS or an embedding backend only when a concrete bottleneck or semantic-search need appears.

## Conclusion

"Graphs and vectors" combines two different needs: sparse relational and exact numeric facts on one side, semantic embeddings on the other. Unifying the first two in a sparse collection model improves both utility and measured hot-query speed, while embeddings add cost without a demonstrated task today.

The evidence supports a hybrid relational canonical store with typed-array projections as the smallest justified next step, not a wholesale graph-vector engine; its measured advantage remains limited to one modest repository and one machine until validated more broadly.
