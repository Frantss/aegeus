import { expect, test } from "vite-plus/test";
import { Repository } from "../src/git/repository";
import type { CommitQuery, GitConnection } from "../src/git/driver";

test("query branches are independent, lazy and reusable", async () => {
  const calls: CommitQuery[] = [];
  let disposed = false;
  let closed = 0;
  const unused = (): never => {
    throw new Error("Unexpected driver operation");
  };
  const connection: GitConnection = {
    resolve: unused,
    refs: unused,
    tree: unused,
    diff: unused,
    blame: unused,
    async *commits(query) {
      calls.push(query);
      try {
        yield {
          oid: "a",
          parents: [],
          author: { name: "Ann", email: "a@example.org" },
          authoredAt: new Date(0),
          committedAt: new Date(0),
        };
        throw new Error("Read past the first row");
      } finally {
        closed++;
      }
    },
    async [Symbol.asyncDispose]() {
      disposed = true;
    },
  };
  {
    await using repo = new Repository(connection);
    const base = repo
      .commits()
      .from("main", "feature")
      .exclude("v1")
      .topological();
    const limited = base.firstParent().limit(2);
    expect(calls).toHaveLength(0);
    await limited.first();
    await base.first();
    await limited.first();
    const common = {
      from: ["main", "feature"],
      exclude: ["v1"],
      topological: true,
    };
    expect(calls[1]).toEqual(common);
    expect(calls[0]).toEqual({ ...common, firstParent: true, limit: 2 });
    expect(calls[2]).toEqual(calls[0]);
    expect(closed).toBe(3);
    expect(() => base.limit(-1)).toThrow(RangeError);
    expect(() => repo.blame("HEAD", "file").lines(0, 1)).toThrow(RangeError);
  }
  expect(disposed).toBe(true);
});
