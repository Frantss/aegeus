#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const { optionalDependencies } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);

const PACKAGE_PREFIX = "@aegeus/cli-";
const SUPPORTED = Object.keys(optionalDependencies).map((name) =>
  name.slice(PACKAGE_PREFIX.length),
);

const key = `${process.platform}-${process.arch}`;
const binary = process.platform === "win32" ? "aegeus.exe" : "aegeus";

function fail(message) {
  process.stderr.write(`aegeus: ${message}\n`);
  process.exit(1);
}

if (!SUPPORTED.includes(key)) {
  fail(`no build for ${key}. Supported platforms: ${SUPPORTED.join(", ")}.`);
}

let binaryPath;
try {
  binaryPath = createRequire(import.meta.url).resolve(
    `${PACKAGE_PREFIX}${key}/bin/${binary}`,
  );
} catch {
  fail(
    `the package ${PACKAGE_PREFIX}${key} is missing. Reinstall aegeus without --omit=optional or --no-optional.`,
  );
}

const result = spawnSync(binaryPath, process.argv.slice(2), {
  stdio: "inherit",
});
if (result.error) fail(result.error.message);
if (result.signal) process.kill(process.pid, result.signal);
process.exit(result.status ?? 1);
