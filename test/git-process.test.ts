import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitRecords, GitError } from "../src/git/drivers/process";

function git(cwd: string, ...args: string[]): string {
  const { exitCode, stdout, stderr } = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed (${exitCode}): ${stderr.toString()}`,
    );
  }
  return stdout.toString();
}

function createRepo(): string {
  const cwd = mkdtempSync(join(tmpdir(), "git-of-theseus-"));
  try {
    git(cwd, "init", "-q");
    git(cwd, "config", "user.name", "Test");
    git(cwd, "config", "user.email", "test@example.org");
    return cwd;
  } catch (error) {
    rmSync(cwd, { recursive: true, force: true });
    throw error;
  }
}

async function collect(iterable: AsyncIterable<string>): Promise<string[]> {
  const records: string[] = [];
  for await (const record of iterable) records.push(record);
  return records;
}

test("splits newline-separated output", async () => {
  const cwd = createRepo();
  try {
    writeFileSync(join(cwd, "a.txt"), "a");
    writeFileSync(join(cwd, "b.txt"), "b");
    git(cwd, "add", ".");
    expect(await collect(gitRecords(cwd, ["ls-files"], "\n"))).toEqual([
      "a.txt",
      "b.txt",
    ]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("splits NUL-separated output", async () => {
  const cwd = createRepo();
  try {
    writeFileSync(join(cwd, "a.txt"), "a");
    writeFileSync(join(cwd, "b.txt"), "b");
    git(cwd, "add", ".");
    expect(await collect(gitRecords(cwd, ["ls-files", "-z"], "\0"))).toEqual([
      "a.txt",
      "b.txt",
    ]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("preserves empty records and drops the trailing phantom", async () => {
  const cwd = createRepo();
  try {
    writeFileSync(join(cwd, "f.txt"), "1");
    git(cwd, "add", "f.txt");
    git(cwd, "commit", "-q", "-m", "one");
    git(
      cwd,
      "commit",
      "-q",
      "--allow-empty",
      "--allow-empty-message",
      "-m",
      "",
    );
    writeFileSync(join(cwd, "f.txt"), "3");
    git(cwd, "add", "f.txt");
    git(cwd, "commit", "-q", "-m", "three");

    expect(
      await collect(gitRecords(cwd, ["log", "--format=%s"], "\n")),
    ).toEqual(["three", "", "one"]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("includes an unterminated final record", async () => {
  const cwd = createRepo();
  try {
    writeFileSync(join(cwd, "f.txt"), "a\nb");
    const oid = git(cwd, "hash-object", "-w", "f.txt").trim();

    expect(
      await collect(gitRecords(cwd, ["cat-file", "blob", oid], "\n")),
    ).toEqual(["a", "b"]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("round-trips multibyte output across chunk boundaries", async () => {
  const cwd = createRepo();
  try {
    const content = "caf\u00e9 \ud83d\ude80 \u7b2c\u4e8c\u884c\n".repeat(
      20_000,
    );
    writeFileSync(join(cwd, "f.txt"), content);
    const oid = git(cwd, "hash-object", "-w", "f.txt").trim();

    expect(
      await collect(gitRecords(cwd, ["cat-file", "blob", oid], "\n")),
    ).toEqual(content.split("\n").slice(0, -1));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("yields nothing for empty output", async () => {
  const cwd = createRepo();
  try {
    expect(await collect(gitRecords(cwd, ["ls-files"], "\n"))).toEqual([]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("treats pathspecs literally without invoking a shell", async () => {
  const cwd = createRepo();
  try {
    writeFileSync(join(cwd, "a.txt"), "a");
    writeFileSync(join(cwd, "*.txt"), "literal");
    writeFileSync(join(cwd, "$(echo injected).txt"), "literal");
    git(cwd, "add", ".");
    expect(
      await collect(gitRecords(cwd, ["ls-files", "--", "*.txt"], "\n")),
    ).toEqual(["*.txt"]);
    expect(
      await collect(
        gitRecords(cwd, ["ls-files", "--", "$(echo injected).txt"], "\n"),
      ),
    ).toEqual(["$(echo injected).txt"]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("throws GitError with exit code and stderr on failure", async () => {
  const cwd = createRepo();
  try {
    let caught: unknown;
    try {
      await collect(
        gitRecords(
          cwd,
          ["cat-file", "blob", "0000000000000000000000000000000000000000"],
          "\n",
        ),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(GitError);
    const failure = caught as GitError;
    expect(failure.exitCode).toBe(128);
    expect(failure.stderr).toMatch(/fatal/);
    expect(failure.message).toContain("128");
    expect(failure.message).toContain("fatal");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("throws the abort reason when the signal is already aborted", async () => {
  const cwd = createRepo();
  try {
    const controller = new AbortController();
    controller.abort(new Error("stopped"));
    await expect(
      gitRecords(cwd, ["ls-files"], "\n", controller.signal).next(),
    ).rejects.toThrow("stopped");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("throws the abort reason when cancelled mid-stream", async () => {
  const cwd = createRepo();
  try {
    const lines = Array.from({ length: 50_000 }, (_, i) => `line${i}`).join(
      "\n",
    );
    writeFileSync(join(cwd, "big.txt"), lines + "\n");
    const oid = git(cwd, "hash-object", "-w", "big.txt").trim();

    const controller = new AbortController();
    const records = gitRecords(
      cwd,
      ["cat-file", "blob", oid],
      "\n",
      controller.signal,
    );
    const first = await records.next();
    expect(first.done).toBe(false);
    expect(first.value).toBe("line0");

    controller.abort(new Error("cancelled"));
    await expect(records.next()).rejects.toThrow("cancelled");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("throws the abort reason while waiting for output", async () => {
  const cwd = createRepo();
  try {
    const controller = new AbortController();
    const records = gitRecords(
      cwd,
      ["-c", "alias.wait=!sleep 5", "wait"],
      "\n",
      controller.signal,
    );
    const pending = records.next();
    setTimeout(() => controller.abort(new Error("blocked")), 50);
    await expect(pending).rejects.toThrow("blocked");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("aborts a child that ignores SIGTERM and writes nothing", async () => {
  const cwd = createRepo();
  try {
    const started = performance.now();
    const controller = new AbortController();
    const script = 'trap "" TERM; sleep 3';
    const records = gitRecords(
      cwd,
      ["-c", `alias.stubborn=!sh -c '${script}'`, "stubborn"],
      "\n",
      controller.signal,
    );
    const pending = records.next();
    setTimeout(() => controller.abort(new Error("ignored")), 50);
    await expect(pending).rejects.toThrow("ignored");
    expect(performance.now() - started).toBeLessThan(1500);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("aborts a child that closes stdout and keeps running", async () => {
  const cwd = createRepo();
  try {
    const started = performance.now();
    const controller = new AbortController();
    const script = 'exec 1>&-; trap "" TERM; sleep 3';
    const records = gitRecords(
      cwd,
      ["-c", `alias.quiet=!sh -c '${script}'`, "quiet"],
      "\n",
      controller.signal,
    );
    const pending = records.next();
    setTimeout(() => controller.abort(new Error("quiet")), 50);
    await expect(pending).rejects.toThrow("quiet");
    expect(performance.now() - started).toBeLessThan(1500);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("disposes the child process on early return", async () => {
  const cwd = createRepo();
  try {
    const lines = Array.from({ length: 50_000 }, (_, i) => `line${i}`).join(
      "\n",
    );
    writeFileSync(join(cwd, "big.txt"), lines + "\n");
    const oid = git(cwd, "hash-object", "-w", "big.txt").trim();

    const records = gitRecords(cwd, ["cat-file", "blob", oid], "\n");
    const seen: string[] = [];
    for await (const record of records) {
      seen.push(record);
      break;
    }
    expect(seen).toEqual(["line0"]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("drains stderr concurrently with stdout", async () => {
  const cwd = createRepo();
  try {
    const script =
      "for i in $(seq 1 20000); do echo err$i >&2; echo out$i; done";
    const records = await collect(
      gitRecords(cwd, ["-c", `alias.noisy=!sh -c '${script}'`, "noisy"], "\n"),
    );
    expect(records.length).toBe(20_000);
    expect(records[0]).toBe("out1");
    expect(records.at(-1)).toBe("out20000");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("captures stderr beyond the pipe buffer on failure", async () => {
  const cwd = createRepo();
  try {
    const script = "for i in $(seq 1 20000); do echo err$i >&2; done; exit 3";
    let caught: unknown;
    try {
      await collect(
        gitRecords(
          cwd,
          ["-c", `alias.noisy=!sh -c '${script}'`, "noisy"],
          "\n",
        ),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(GitError);
    const failure = caught as GitError;
    expect(failure.exitCode).toBe(3);
    expect(failure.stderr).toContain("err20000");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("stops a child that ignores SIGTERM on early return", async () => {
  const cwd = createRepo();
  try {
    const started = performance.now();
    const script = 'echo start; trap "" TERM; sleep 3';
    const records = gitRecords(
      cwd,
      ["-c", `alias.stubborn=!sh -c '${script}'`, "stubborn"],
      "\n",
    );
    for await (const record of records) {
      expect(record).toBe("start");
      break;
    }
    expect(performance.now() - started).toBeLessThan(1500);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
