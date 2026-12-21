import { spawnSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { devNull } from "node:os";
import { dirname, join } from "node:path";

type Author = { name: string; email: string };

export type FixtureCommit = {
  message: string;
  author: Author;
  date: string;
  files: Record<string, string | null>;
};

const lines = (...values: string[]) => values.join("\n") + "\n";

const appV1 = lines(
  "export const version = 1;",
  "export function start() {",
  "  return version;",
  "}",
);

const appV2 = lines(
  "export const version = 2;",
  "export function start() {",
  "  return version;",
  "}",
  "export function stop() {",
  "  return null;",
  "}",
);

const appV3 = lines(
  "export const version = 3;",
  "export function start() {",
  "  return version;",
  "}",
  "export function stop() {",
  "  return null;",
  "}",
  "export function status() {",
  '  return "ok";',
  "}",
);

const appV4 = appV3.replace("version = 3", "version = 4");

const coreV1 = lines(
  "export function add(a: number, b: number) {",
  "  return a + b;",
  "}",
  "export const limit = 10;",
);

const coreV2 = lines(
  "export function add(a: number, b: number): number {",
  "  return a + b;",
  "}",
  "export const limit = 10;",
);

const coreV3 = lines(
  "export function add(a: number, b: number): number {",
  '  if (!Number.isFinite(a)) throw new Error("a");',
  "  return a + b;",
  "}",
  "export const limit = 100;",
);

export const FIXTURE_COMMITS: readonly FixtureCommit[] = [
  {
    message: "add application sources",
    author: { name: "Alice", email: "alice@alpha.example" },
    date: "2019-01-06T09:00:00+00:00",
    files: {
      "app.ts": appV1,
      "tool.py": lines("def main():", "    return 1"),
    },
  },
  {
    message: "add core library and service",
    author: { name: "Bob", email: "bob@beta.example" },
    date: "2019-02-10T09:00:00+00:00",
    files: {
      "src/lib/core.ts": coreV1,
      "pkg/deep/mod.py": lines("def fetch():", '    return "value"'),
    },
  },
  {
    message: "extend app entry point",
    author: { name: "Alice", email: "alice@alpha.example" },
    date: "2019-03-03T09:00:00+00:00",
    files: { "app.ts": appV2 },
  },
  {
    message: "tidy core types",
    author: { name: "Bob", email: "bob@beta.example" },
    date: "2019-03-05T09:00:00+00:00",
    files: { "src/lib/core.ts": coreV2 },
  },
  {
    message: "modernize tool and add util",
    author: { name: "Erin", email: "erin@gamma.example" },
    date: "2020-06-01T09:00:00+00:00",
    files: {
      "tool.py": lines("def main() -> int:", "    return 2"),
      "src/lib/util.ts": lines(
        "export const enabled = true;",
        "export const retries = 3;",
      ),
    },
  },
  {
    message: "tune retries",
    author: { name: "Dave", email: "dave@gamma.example" },
    date: "2020-06-03T09:00:00+00:00",
    files: {
      "src/lib/util.ts": lines(
        "export const enabled = true;",
        "export const retries = 5;",
        "export const timeout = 30;",
      ),
    },
  },
  {
    message: "remove service and expand app",
    author: { name: "Bob", email: "bob@beta.example" },
    date: "2021-05-04T09:00:00+00:00",
    files: {
      "app.ts": appV3,
      "pkg/deep/mod.py": null,
    },
  },
  {
    message: "harden core",
    author: { name: "Carol", email: "carol@alpha.example" },
    date: "2022-08-09T09:00:00+00:00",
    files: { "src/lib/core.ts": coreV3 },
  },
  {
    message: "release version four",
    author: { name: "Alice", email: "alice@alpha.example" },
    date: "2023-02-14T09:00:00+00:00",
    files: { "app.ts": appV4 },
  },
];

const isolatedEnvironment = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: devNull,
  TZ: "UTC",
};

const git = (
  directory: string,
  args: string[],
  environment: Record<string, string> = {},
) => {
  const result = spawnSync("git", args, {
    cwd: directory,
    encoding: "utf8",
    env: { ...process.env, ...isolatedEnvironment, ...environment },
  });
  if (result.status !== 0)
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
};

export const buildFixture = async (directory: string) => {
  await mkdir(directory, { recursive: true });
  git(directory, ["init", "-q", "-b", "master", "--object-format=sha1"]);
  git(directory, ["config", "core.autocrlf", "false"]);
  git(directory, ["config", "commit.gpgsign", "false"]);

  for (const commit of FIXTURE_COMMITS) {
    for (const [path, content] of Object.entries(commit.files)) {
      const absolute = join(directory, path);
      if (content === null) {
        await rm(absolute, { force: true });
        continue;
      }
      await mkdir(dirname(absolute), { recursive: true });
      await writeFile(absolute, content);
    }
    git(directory, ["add", "-A"]);
    git(directory, ["commit", "-q", "-m", commit.message, "--no-gpg-sign"], {
      GIT_AUTHOR_NAME: commit.author.name,
      GIT_AUTHOR_EMAIL: commit.author.email,
      GIT_AUTHOR_DATE: commit.date,
      GIT_COMMITTER_NAME: commit.author.name,
      GIT_COMMITTER_EMAIL: commit.author.email,
      GIT_COMMITTER_DATE: commit.date,
    });
  }
};
