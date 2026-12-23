import { expect, test } from "vite-plus/test";
import {
  mkdtemp,
  rm,
  writeFile,
  mkdir,
  readFile,
  readdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectMonthlyChanges } from "../src/analysis/monthly-changes";

test("collects first-parent monthly diffs and selected rename boundaries", async () => {
  const root = await mkdtemp(join(tmpdir(), "monthly-changes-"));
  const git = (args: string[], date?: string) => {
    const result = Bun.spawnSync(["git", ...args], {
      cwd: root,
      env: {
        ...process.env,
        ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  try {
    git(["init", "-q"]);
    git(["config", "user.name", "Test"]);
    git(["config", "user.email", "test@example.com"]);
    await mkdir(join(root, "in"));
    await mkdir(join(root, "out"));
    await writeFile(join(root, "in", "a.ts"), "one\ntwo\nthree\n");
    git(["add", "."]);
    git(["commit", "-qm", "root"], "2024-01-15T12:00:00Z");
    git(["mv", "in/a.ts", "out/a.ts"]);
    git(["commit", "-qm", "leave"], "2024-03-15T12:00:00Z");
    git(["mv", "out/a.ts", "in/a.ts"]);
    git(["commit", "-qm", "enter"], "2024-04-15T12:00:00Z");
    await writeFile(join(root, "in", "binary.ts"), new Uint8Array([0, 1, 2]));
    git(["add", "."]);
    git(["commit", "-qm", "binary"], "2024-05-15T12:00:00Z");
    const anchorOid = git(["rev-parse", "HEAD"]);
    const result = await collectMonthlyChanges({
      root,
      anchorOid,
      selection: { include: ["in/**"], exclude: [], allFiles: false },
      ignoreWhitespace: false,
    });
    expect(result.months).toEqual([
      { monthUtc: "2024-01", addedLines: 3, deletedLines: 0 },
      { monthUtc: "2024-02", addedLines: 0, deletedLines: 0 },
      { monthUtc: "2024-03", addedLines: 0, deletedLines: 3 },
      { monthUtc: "2024-04", addedLines: 3, deletedLines: 0 },
      { monthUtc: "2024-05", addedLines: null, deletedLines: null },
    ]);
    const controller = new AbortController();
    controller.abort();
    await expect(
      collectMonthlyChanges({
        root,
        anchorOid,
        selection: { include: [], exclude: [], allFiles: true },
        ignoreWhitespace: false,
        signal: controller.signal,
      }),
    ).rejects.toBeDefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("caches exact eligible results, invalidates options and config, and repairs malformed entries", async () => {
  const base = await mkdtemp(join(tmpdir(), "monthly-cache-"));
  const root = join(base, "repo");
  const cacheDirectory = join(base, "cache");
  await mkdir(root);
  const git = (args: string[], cwd = root) => {
    const result = Bun.spawnSync(["git", ...args], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  try {
    git(["init", "-q"]);
    git(["config", "user.name", "Test"]);
    git(["config", "user.email", "test@example.com"]);
    await writeFile(join(root, "a.ts"), "one\ntwo\n");
    git(["add", "."]);
    git(["commit", "-qm", "root"]);
    const anchorOid = git(["rev-parse", "HEAD"]);
    const options = {
      root,
      anchorOid,
      selection: { include: [], exclude: [], allFiles: true },
      ignoreWhitespace: false,
      cacheDirectory,
    };
    const cold = await collectMonthlyChanges(options);
    const warm = await collectMonthlyChanges(options);
    expect(warm).toEqual(cold);
    let files = await readdir(cacheDirectory);
    expect(files).toHaveLength(1);
    const cachedContent = await readFile(
      join(cacheDirectory, files[0]!),
      "utf8",
    );
    expect(await collectMonthlyChanges(options)).toEqual(cold);
    expect(await readFile(join(cacheDirectory, files[0]!), "utf8")).toBe(
      cachedContent,
    );
    expect(files[0]).not.toContain("a.ts");
    await writeFile(join(cacheDirectory, files[0]!), "{broken");
    expect(await collectMonthlyChanges(options)).toEqual(cold);
    expect(await readFile(join(cacheDirectory, files[0]!), "utf8")).toBe(
      cachedContent,
    );
    await collectMonthlyChanges({ ...options, ignoreWhitespace: true });
    git(["config", "diff.algorithm", "histogram"]);
    await collectMonthlyChanges(options);
    files = await readdir(cacheDirectory);
    expect(files).toHaveLength(3);
    const beforeNoCache = await readdir(cacheDirectory);
    await collectMonthlyChanges({ ...options, cacheDirectory: undefined });
    expect(await readdir(cacheDirectory)).toEqual(beforeNoCache);
    const controller = new AbortController();
    controller.abort();
    await expect(
      collectMonthlyChanges({ ...options, signal: controller.signal }),
    ).rejects.toBeDefined();
    const replacement = git([
      "commit-tree",
      `${anchorOid}^{tree}`,
      "-m",
      "replacement",
    ]);
    git(["replace", anchorOid, replacement]);
    expect(await collectMonthlyChanges(options)).toEqual(cold);
    expect(await readdir(cacheDirectory)).toEqual(beforeNoCache);
    git(["replace", "-d", anchorOid]);
    await writeFile(join(root, ".git", "info", "grafts"), `${anchorOid}\n`);
    expect(await collectMonthlyChanges(options)).toEqual(cold);
    expect(await readdir(cacheDirectory)).toEqual(beforeNoCache);
    await rm(join(root, ".git", "info", "grafts"));
    const before = await readdir(cacheDirectory);
    await writeFile(join(root, ".gitattributes"), "*.ts -diff\n");
    const binary = await collectMonthlyChanges(options);
    expect(binary.months[0]?.addedLines).toBeNull();
    expect(await readdir(cacheDirectory)).toEqual(before);
    const filtered = await collectMonthlyChanges({
      ...options,
      selection: { include: ["none/**"], exclude: [], allFiles: true },
    });
    expect(filtered.months[0]?.addedLines).toBe(0);
    expect(filtered.binaryPolicy).toContain(
      "filtered binary changes are excluded",
    );
    const shallow = join(base, "shallow");
    git(["clone", "-q", "--depth=1", `file://${root}`, shallow], base);
    const shallowCache = join(base, "shallow-cache");
    await expect(
      collectMonthlyChanges({
        ...options,
        root: shallow,
        cacheDirectory: shallowCache,
      }),
    ).rejects.toThrow("shallow");
    await expect(readdir(shallowCache)).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("warm cache skips Git log and cancellation stops Git without another cache write", async () => {
  const base = await mkdtemp(join(tmpdir(), "monthly-abort-"));
  const root = join(base, "repo");
  const bin = join(base, "bin");
  const cache = join(base, "cache");
  const marker = join(base, "started");
  const delay = join(base, "delay");
  await mkdir(root);
  await mkdir(bin);
  const git = (args: string[]) => {
    const result = Bun.spawnSync(["git", ...args], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (result.exitCode) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  try {
    git(["init", "-q"]);
    git(["config", "user.name", "Test"]);
    git(["config", "user.email", "test@example.com"]);
    await writeFile(join(root, "a.ts"), "one\n");
    git(["add", "."]);
    git(["commit", "-qm", "root"]);
    const oid = git(["rev-parse", "HEAD"]);
    const executable = Bun.spawnSync(["which", "git"], { stdout: "pipe" })
      .stdout.toString()
      .trim();
    await writeFile(
      join(bin, "git"),
      `#!/bin/sh\nfor arg in "$@"; do if [ "$arg" = log ]; then echo log >> '${marker}'; if [ -f '${delay}' ]; then exec sleep 30; fi; fi; done\nexec '${executable}' "$@"\n`,
      { mode: 0o755 },
    );
    const module = join(
      import.meta.dirname,
      "../src/analysis/monthly-changes.ts",
    );
    const script = `import { collectMonthlyChanges } from ${JSON.stringify(module)}; import { writeFile } from "node:fs/promises"; const options = {root:${JSON.stringify(root)}, anchorOid:${JSON.stringify(oid)}, selection:{include:[],exclude:[],allFiles:true},ignoreWhitespace:false,cacheDirectory:${JSON.stringify(cache)}}; const cold = await collectMonthlyChanges(options); const warm = await collectMonthlyChanges(options); if (JSON.stringify(cold) !== JSON.stringify(warm)) process.exit(4); await writeFile(${JSON.stringify(delay)}, ""); const controller = new AbortController(); setTimeout(() => controller.abort(), 1500); try { await collectMonthlyChanges({...options,ignoreWhitespace:true,signal:controller.signal}); process.exit(2); } catch (error) { if (!controller.signal.aborted) { console.error(error); process.exit(3); } }`;
    const child = Bun.spawn([process.execPath, "-e", script], {
      cwd: root,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      stdout: "pipe",
      stderr: "pipe",
    });
    const stderr = await new Response(child.stderr).text();
    expect({ status: await child.exited, stderr }).toEqual({
      status: 0,
      stderr: "",
    });
    expect((await readFile(marker, "utf8")).trim().split("\n")).toHaveLength(3);
    expect(await readdir(cache)).toHaveLength(1);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("checks historical path attributes but ignores unrelated dependency attributes", async () => {
  const base = await mkdtemp(join(tmpdir(), "monthly-attributes-"));
  const root = join(base, "repo");
  const cacheDirectory = join(base, "cache");
  await mkdir(root);
  const git = (args: string[]) => {
    const result = Bun.spawnSync(["git", ...args], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  try {
    git(["init", "-q"]);
    git(["config", "user.name", "Test"]);
    git(["config", "user.email", "test@example.com"]);
    await mkdir(join(root, "src"));
    await writeFile(join(root, ".gitignore"), "node_modules/\n");
    await writeFile(join(root, "src", "old.ts"), "one\ntwo\n");
    git(["add", "."]);
    git(["commit", "-qm", "add"]);
    git(["rm", "-q", "src/old.ts"]);
    git(["commit", "-qm", "remove"]);
    await mkdir(join(root, "node_modules", "dependency"), { recursive: true });
    await writeFile(
      join(root, "node_modules", "dependency", ".gitattributes"),
      "* -diff\n",
    );
    const options = {
      root,
      cacheDirectory,
      anchorOid: git(["rev-parse", "HEAD"]),
      selection: { include: ["src/**"], exclude: [], allFiles: true },
      ignoreWhitespace: false,
    };
    const cold = await collectMonthlyChanges(options);
    expect(cold.months[0]?.addedLines).toBe(2);
    const files = await readdir(cacheDirectory);
    expect(files).toHaveLength(1);
    const cachePath = join(cacheDirectory, files[0]!);
    const original = await readFile(cachePath, "utf8");
    await writeFile(
      join(root, "node_modules", "dependency", ".gitattributes"),
      "* diff\n",
    );
    expect(await collectMonthlyChanges(options)).toEqual(cold);
    expect(await readFile(cachePath, "utf8")).toBe(original);
    await mkdir(join(root, "src"), { recursive: true });
    const relevant = join(root, "src", ".gitattributes");
    await writeFile(relevant, "*.ts -diff\n");
    expect(
      (await collectMonthlyChanges(options)).months[0]?.addedLines,
    ).toBeNull();
    expect(await readFile(cachePath, "utf8")).not.toBe(original);
    await writeFile(relevant, "*.ts diff\n");
    expect(await collectMonthlyChanges(options)).toEqual(cold);
    await writeFile(relevant, "*.ts -diff\n");
    git(["add", "src/.gitattributes"]);
    await rm(relevant);
    expect(await collectMonthlyChanges(options)).toEqual(
      await collectMonthlyChanges({ ...options, cacheDirectory: undefined }),
    );
    const beforeExternal = await readFile(cachePath, "utf8");
    const infoAttributes = join(root, ".git", "info", "attributes");
    await writeFile(infoAttributes, "src/*.ts -diff\n");
    expect(await collectMonthlyChanges(options)).toEqual(
      await collectMonthlyChanges({ ...options, cacheDirectory: undefined }),
    );
    expect(await readFile(cachePath, "utf8")).toBe(beforeExternal);
    await rm(infoAttributes);
    const globalAttributes = join(base, "global-attributes");
    await writeFile(globalAttributes, "*.ts -diff\n");
    git(["config", "core.attributesFile", globalAttributes]);
    expect(await collectMonthlyChanges(options)).toEqual(
      await collectMonthlyChanges({ ...options, cacheDirectory: undefined }),
    );
    expect(await readdir(cacheDirectory)).toEqual(files);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("matches Git for merge, copied and unusual paths, and whitespace", async () => {
  const root = await mkdtemp(join(tmpdir(), "monthly-git-"));
  const git = (args: string[], date?: string) => {
    const result = Bun.spawnSync(["git", ...args], {
      cwd: root,
      env: {
        ...process.env,
        ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  try {
    git(["init", "-q"]);
    git(["config", "user.name", "Test"]);
    git(["config", "user.email", "test@example.com"]);
    const path = "odd\tname\n.ts";
    await writeFile(join(root, path), "first line\nsecond line\n");
    git(["add", "."]);
    git(["commit", "-qm", "root"], "2024-01-02T12:00:00Z");
    const main = git(["branch", "--show-current"]);
    git(["checkout", "-qb", "feature"]);
    await writeFile(join(root, "copy.ts"), "first line\nsecond line\n");
    git(["add", "."]);
    git(["commit", "-qm", "copy"], "2024-02-02T12:00:00Z");
    git(["checkout", "-q", main]);
    await writeFile(join(root, path), "first  line\nsecond line\n");
    git(["add", "."]);
    git(["commit", "-qm", "space"], "2024-03-02T12:00:00Z");
    git(
      ["merge", "--no-ff", "-qm", "merge", "feature"],
      "2024-04-02T12:00:00Z",
    );
    const anchorOid = git(["rev-parse", "HEAD"]);
    const options = {
      root,
      anchorOid,
      selection: { include: [], exclude: [], allFiles: true },
      ignoreWhitespace: false,
    };
    const normal = await collectMonthlyChanges(options);
    expect(normal.months).toEqual([
      { monthUtc: "2024-01", addedLines: 2, deletedLines: 0 },
      { monthUtc: "2024-02", addedLines: 0, deletedLines: 0 },
      { monthUtc: "2024-03", addedLines: 1, deletedLines: 1 },
      { monthUtc: "2024-04", addedLines: 2, deletedLines: 0 },
    ]);
    expect(git(["diff", "--numstat", "HEAD^", "HEAD"])).toBe("2\t0\tcopy.ts");
    const whitespace = await collectMonthlyChanges({
      ...options,
      ignoreWhitespace: true,
    });
    expect(whitespace.months[2]).toEqual({
      monthUtc: "2024-03",
      addedLines: 0,
      deletedLines: 0,
    });
    const empty = await collectMonthlyChanges({
      ...options,
      selection: { include: ["missing/**"], exclude: [], allFiles: true },
    });
    expect(
      empty.months.every(
        (month) => month.addedLines === 0 && month.deletedLines === 0,
      ),
    ).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
