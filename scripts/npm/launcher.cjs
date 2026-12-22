#!/usr/bin/env node
"use strict";

const { spawnSync } = require("node:child_process");
const { optionalDependencies } = require("../package.json");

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
  binaryPath = require.resolve(`${PACKAGE_PREFIX}${key}/bin/${binary}`);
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
