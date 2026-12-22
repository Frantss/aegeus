import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Commit } from "../src/git";
import { openStore } from "../src/storage";

const commit = (
  oid: string,
  parents: string[] = [],
  time = 1_700_000_000_000,
): Commit => ({
  oid,
  parents,
  author: { name: "Test Author", email: "author@example.org" },
  authoredAt: new Date(time),
  committedAt: new Date(time + 1_000),
});

const withDirectory = async (run: (directory: string) => Promise<void>) => {
  const directory = await mkdtemp(join(tmpdir(), "aegeus-storage-"));
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};

test("persists commits, changes and blame across close and reopen", async () =>
  withDirectory(async (directory) => {
    const path = join(directory, "repository.db");
    const root = commit("a".repeat(40), [], 1_700_000_000_000);
    const child = commit("b".repeat(40), [root.oid], 1_700_000_100_000);
    {
      const store = await openStore(path);
      store.putCommits([root, child]);
      store.putChanges([
        { commit: root.oid, paths: ["src/main.ts", "README.md"] },
        { commit: child.oid, paths: ["src/main.ts"] },
      ]);
      store.putBlame(
        child.oid,
        "src/main.ts",
        false,
        new Map([
          [root.oid, 3],
          [child.oid, 2],
        ]),
      );
      await store[Symbol.asyncDispose]();
    }
    await using reopened = await openStore(path);
    expect(reopened.getCommit(root.oid)).toEqual(root);
    expect(reopened.getCommit(child.oid)).toEqual(child);
    expect(reopened.getCommit("missing")).toBeUndefined();
    expect(reopened.hasChanges(root.oid)).toBe(true);
    expect(reopened.hasChanges(child.oid)).toBe(true);
    expect(reopened.hasChanges("missing")).toBe(false);
    expect([...reopened.changes(child.oid)]).toEqual([
      { commit: root.oid, path: "README.md" },
      { commit: root.oid, path: "src/main.ts" },
      { commit: child.oid, path: "src/main.ts" },
    ]);
    expect(reopened.getBlame(child.oid, "src/main.ts", false)).toEqual(
      new Map([
        [root.oid, 3],
        [child.oid, 2],
      ]),
    );
    expect(reopened.getBlame(child.oid, "src/main.ts", true)).toBeUndefined();
    expect(reopened.getBlame(child.oid, "other.ts", false)).toBeUndefined();
  }));

test("preserves parent order and changes only the first-parent chain", async () =>
  withDirectory(async (directory) => {
    const store = await openStore(join(directory, "repository.db"));
    await using _ = store;
    const root = commit("1", []);
    const side = commit("2", [root.oid]);
    const main = commit("3", [root.oid]);
    const merge = commit("4", [main.oid, side.oid]);
    store.putCommits([root, side, main, merge]);
    expect(store.getCommit(merge.oid)?.parents).toEqual([main.oid, side.oid]);
    store.putChanges([
      { commit: root.oid, paths: ["root.ts"] },
      { commit: side.oid, paths: ["side.ts"] },
      { commit: main.oid, paths: ["main.ts"] },
      { commit: merge.oid, paths: ["merge.ts"] },
    ]);
    expect([...store.changes(merge.oid)]).toEqual([
      { commit: root.oid, path: "root.ts" },
      { commit: main.oid, path: "main.ts" },
      { commit: merge.oid, path: "merge.ts" },
    ]);

    store.putCommits([{ ...merge, parents: [side.oid, main.oid] }]);
    expect(store.getCommit(merge.oid)?.parents).toEqual([side.oid, main.oid]);
    expect([...store.changes(merge.oid)]).toEqual([
      { commit: root.oid, path: "root.ts" },
      { commit: side.oid, path: "side.ts" },
      { commit: merge.oid, path: "merge.ts" },
    ]);
  }));

test("is idempotent and replaces existing change and blame rows", async () =>
  withDirectory(async (directory) => {
    const store = await openStore(join(directory, "repository.db"));
    await using _ = store;
    const first = commit("first", []);
    const second = commit("second", [first.oid]);
    store.putCommits([first, second]);
    store.putCommits([first, second]);
    store.putCommits([second]);
    expect(store.getCommit(first.oid)).toEqual(first);
    expect(store.getCommit(second.oid)).toEqual(second);
    expect(store.getCommit(second.oid)?.parents).toEqual([first.oid]);

    store.putChanges([{ commit: first.oid, paths: ["a.ts", "b.ts", "a.ts"] }]);
    store.putChanges([{ commit: first.oid, paths: ["a.ts", "b.ts"] }]);
    expect([...store.changes(first.oid)]).toEqual([
      { commit: first.oid, path: "a.ts" },
      { commit: first.oid, path: "b.ts" },
    ]);
    store.putChanges([{ commit: first.oid, paths: ["c.ts"] }]);
    expect([...store.changes(first.oid)]).toEqual([
      { commit: first.oid, path: "c.ts" },
    ]);

    const lines = new Map([
      ["first", 4],
      ["second", 1],
    ]);
    store.putBlame(second.oid, "a.ts", false, lines);
    store.putBlame(second.oid, "a.ts", false, lines);
    expect(store.getBlame(second.oid, "a.ts", false)).toEqual(lines);
    store.putBlame(second.oid, "a.ts", false, new Map([["first", 5]]));
    expect(store.getBlame(second.oid, "a.ts", false)).toEqual(
      new Map([["first", 5]]),
    );
  }));

test("isolates blame by ignoreWhitespace option", async () =>
  withDirectory(async (directory) => {
    const store = await openStore(join(directory, "repository.db"));
    await using _ = store;
    const root = commit("root", []);
    store.putCommits([root]);
    store.putBlame(root.oid, "file.ts", false, new Map([[root.oid, 7]]));
    store.putBlame(root.oid, "file.ts", true, new Map([[root.oid, 2]]));
    expect(store.getBlame(root.oid, "file.ts", false)).toEqual(
      new Map([[root.oid, 7]]),
    );
    expect(store.getBlame(root.oid, "file.ts", true)).toEqual(
      new Map([[root.oid, 2]]),
    );
    store.putBlame(root.oid, "file.ts", true, new Map([[root.oid, 0]]));
    expect(store.getBlame(root.oid, "file.ts", false)).toEqual(
      new Map([[root.oid, 7]]),
    );
    expect(store.getBlame(root.oid, "file.ts", true)).toEqual(
      new Map([[root.oid, 0]]),
    );
  }));

test("isolates scoped blame from other scopes and legacy paths", async () =>
  withDirectory(async (directory) => {
    await using store = await openStore(join(directory, "repository.db"));
    const root = commit("root");
    store.putCommits([root]);
    const legacy = new Map([[root.oid, 1]]);
    const scoped = new Map([[root.oid, 2]]);
    const other = new Map([[root.oid, 3]]);
    store.putBlame(root.oid, "nested/file.ts", false, legacy);
    store.putBlame(root.oid, "nested/file.ts", false, scoped, "insights-v1");
    store.putBlame(root.oid, "file.ts", false, other, "insights-v1_extra");
    expect(store.getBlamesForCommit(root.oid, false)).toEqual(
      new Map([["nested/file.ts", legacy]]),
    );
    expect(store.getBlamesForCommit(root.oid, false, "insights-v1")).toEqual(
      new Map([["nested/file.ts", scoped]]),
    );
    expect(
      store.getBlamesForCommit(root.oid, false, "insights-v1_extra"),
    ).toEqual(new Map([["file.ts", other]]));
    expect(store.hasBlameForCommit(root.oid, false, "insights-v1_ext")).toBe(
      false,
    );
    expect(
      store.getBlame(root.oid, "file.ts", false, "insights-v1"),
    ).toBeUndefined();
    expect(store.getBlame(root.oid, "nested/file.ts", false)).toEqual(legacy);
    expect(
      store.getBlame(root.oid, "nested/file.ts", false, "insights-v1"),
    ).toEqual(scoped);

    for (const scope of ["", "insights-v1/nested", "%", "a b"]) {
      expect(() => store.hasBlameForCommit(root.oid, false, scope)).toThrow();
      expect(() => store.getBlamesForCommit(root.oid, false, scope)).toThrow();
      expect(() => store.getBlame(root.oid, "file.ts", false, scope)).toThrow();
      expect(() =>
        store.putBlame(root.oid, "file.ts", false, other, scope),
      ).toThrow();
    }
    expect(() =>
      store.putBlame(root.oid, "/insights-v1/nested/file.ts", false, other),
    ).toThrow();
    expect(() =>
      store.getBlame(root.oid, "/insights-v1/nested/file.ts", false),
    ).toThrow();
    expect(() =>
      store.putChanges([{ commit: root.oid, paths: ["/absolute"] }]),
    ).toThrow();
    expect(
      store.getBlame(root.oid, "nested/file.ts", false, "insights-v1"),
    ).toEqual(scoped);
  }));

test("stores explicit empty change sets and empty blame results", async () =>
  withDirectory(async (directory) => {
    const store = await openStore(join(directory, "repository.db"));
    await using _ = store;
    const root = commit("root", []);
    const empty = commit("empty", [root.oid]);
    store.putCommits([root, empty]);
    store.putChanges([{ commit: empty.oid, paths: [] }]);
    store.putBlame(empty.oid, "empty.ts", false, new Map());
    expect(store.hasChanges(empty.oid)).toBe(true);
    expect([...store.changes(empty.oid)]).toEqual([]);
    expect(store.getBlame(empty.oid, "empty.ts", false)).toEqual(new Map());
    expect(store.getBlame(empty.oid, "empty.ts", true)).toBeUndefined();
    expect([...store.changes("unknown")]).toEqual([]);
  }));

test("rolls back failed batches and keeps previous data", async () =>
  withDirectory(async (directory) => {
    const store = await openStore(join(directory, "repository.db"));
    await using _ = store;
    const root = commit("root", []);
    const child = commit("child", [root.oid]);
    store.putCommits([root, child]);
    store.putChanges([{ commit: root.oid, paths: ["original.ts"] }]);
    store.putBlame(root.oid, "original.ts", false, new Map([[root.oid, 3]]));

    expect(() =>
      store.putCommits([
        commit("next", [], 1_700_000_000_000),
        {
          ...commit("broken", []),
          authoredAt: new Date(Number.NaN),
        },
      ]),
    ).toThrow(RangeError);
    expect(store.getCommit("next")).toBeUndefined();

    expect(() =>
      store.putChanges([
        { commit: root.oid, paths: ["replacement.ts"] },
        { commit: "unregistered", paths: ["lost.ts"] },
      ]),
    ).toThrow();
    expect([...store.changes(root.oid)]).toEqual([
      { commit: root.oid, path: "original.ts" },
    ]);
    expect(store.hasChanges("unregistered")).toBe(false);

    expect(() =>
      store.putBlame(
        root.oid,
        "original.ts",
        false,
        new Map([
          [root.oid, 1],
          [child.oid, -1],
        ]),
      ),
    ).toThrow(RangeError);
    expect(store.getBlame(root.oid, "original.ts", false)).toEqual(
      new Map([[root.oid, 3]]),
    );
  }));

test("rejects an incompatible schema version", async () =>
  withDirectory(async (directory) => {
    const path = join(directory, "repository.db");
    const store = await openStore(path);
    await store[Symbol.asyncDispose]();
    const database = new Database(path);
    database.exec("pragma user_version = 999");
    database.close();
    await expect(openStore(path)).rejects.toThrow();
  }));

test("refuses unrelated SQLite databases before migrating and leaves them unchanged", async () =>
  withDirectory(async (directory) => {
    const path = join(directory, "unrelated.db");
    const foreign = new Database(path);
    foreign.exec(
      "create table notes (id integer primary key, body text not null); insert into notes (body) values ('keep me');",
    );
    foreign.close();
    const digest = async () =>
      createHash("sha256")
        .update(new Uint8Array(await Bun.file(path).arrayBuffer()))
        .digest("hex");
    const before = await digest();
    await expect(openStore(path)).rejects.toThrow("Refusing to open");
    expect(await digest()).toBe(before);
    expect(await readdir(directory)).toEqual(["unrelated.db"]);
    const check = new Database(path, { readonly: true });
    try {
      expect(check.query("select body from notes").all()).toEqual([
        { body: "keep me" },
      ]);
      expect(
        check
          .query(
            "select name from sqlite_schema where type = 'table' and name = 'commits'",
          )
          .all(),
      ).toEqual([]);
    } finally {
      check.close();
    }
  }));

test("handles a long linear history without path-string growth", async () =>
  withDirectory(async (directory) => {
    const store = await openStore(join(directory, "repository.db"));
    await using _ = store;
    const count = 3_000;
    const oid = (index: number) => String(index).padStart(8, "0");
    const commits: Commit[] = [];
    for (let index = 0; index < count; index++) {
      commits.push(
        commit(oid(index), index === 0 ? [] : [oid(index - 1)], index * 1_000),
      );
    }
    store.putCommits(commits);
    store.putChanges(
      commits.map((item, index) => ({
        commit: item.oid,
        paths: [`file-${index % 20}.ts`],
      })),
    );
    const changes = [...store.changes(oid(count - 1))];
    expect(changes).toHaveLength(count);
    expect(changes[0]).toEqual({ commit: oid(0), path: `file-0.ts` });
    expect(changes.at(-1)).toEqual({
      commit: oid(count - 1),
      path: `file-${(count - 1) % 20}.ts`,
    });
  }));

test("works in a compiled AOT executable without project files", async () =>
  withDirectory(async (directory) => {
    const storageEntry = join(import.meta.dir, "..", "src", "storage", "index");
    const entry = join(directory, "probe.ts");
    const executable = join(directory, "probe");
    const databasePath = join(directory, "store.db");
    await writeFile(
      entry,
      [
        `import { openStore } from ${JSON.stringify(storageEntry)};`,
        "const store = await openStore(process.argv[2]);",
        "store.putCommits([{",
        "  oid: 'root',",
        "  parents: [],",
        "  author: { name: 'A', email: 'a@example.org' },",
        "  authoredAt: new Date(1000),",
        "  committedAt: new Date(2000),",
        "}]);",
        "store.putChanges([{ commit: 'root', paths: ['a.ts'] }]);",
        "store.putBlame('root', 'a.ts', false, new Map([['root', 1]]));",
        "console.log(JSON.stringify({",
        "  commit: store.getCommit('root'),",
        "  changes: [...store.changes('root')],",
        "  blame: [...(store.getBlame('root', 'a.ts', false) ?? [])],",
        "}));",
        "await store[Symbol.asyncDispose]();",
      ].join("\n"),
    );
    const build = await Bun.build({
      entrypoints: [entry],
      target: "bun",
      tsconfig: join(import.meta.dir, "..", "tsconfig.base.json"),
      compile: { outfile: executable, aot: true },
    });
    expect(build.success).toBe(true);
    const result = Bun.spawnSync([executable, databasePath], {
      cwd: directory,
    });
    expect(result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString())).toEqual({
      commit: {
        oid: "root",
        parents: [],
        author: { name: "A", email: "a@example.org" },
        authoredAt: new Date(1000).toISOString(),
        committedAt: new Date(2000).toISOString(),
      },
      changes: [{ commit: "root", path: "a.ts" }],
      blame: [["root", 1]],
    });
  }));
