import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import rootPackage from "../../package.json" with { type: "json" };
import { findPlatform, HOST_KEY, platformPackageName } from "./platforms";

const ROOT = join(import.meta.dir, "..", "..");
const STAGED = join(ROOT, "dist", "npm");
const TARBALLS = join(STAGED, "tarballs");

function run(command: string[], cwd: string): string {
  const result = Bun.spawnSync(command, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = result.stdout.toString();
  if (result.exitCode !== 0) {
    throw new Error(
      `${command.join(" ")} exited with ${result.exitCode}\n${stdout}${result.stderr.toString()}`,
    );
  }
  return stdout;
}

function tarballPath(packageName: string): string {
  const fileName = `${packageName.replace("@", "").replace("/", "-")}-${rootPackage.version}.tgz`;
  const path = join(TARBALLS, fileName);
  if (!existsSync(path)) {
    throw new Error(
      `Missing ${path}. Run: npm pack dist/npm/aegeus dist/npm/cli-* --pack-destination dist/npm/tarballs`,
    );
  }
  return path;
}

const hostPackage = platformPackageName(findPlatform(HOST_KEY));

if (process.argv.includes("--pack")) {
  await mkdir(TARBALLS, { recursive: true });
  run(
    [
      "npm",
      "pack",
      join(STAGED, "aegeus"),
      join(STAGED, `cli-${HOST_KEY}`),
      "--pack-destination",
      TARBALLS,
    ],
    ROOT,
  );
}

const mainTarball = tarballPath("aegeus");
const platformTarball = tarballPath(hostPackage);

const workspace = await mkdtemp(join(tmpdir(), "aegeus-package-"));
try {
  await writeFile(join(workspace, "package.json"), '{"private":true}');
  run(
    [
      "npm",
      "install",
      "--offline",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-package-lock",
      mainTarball,
      platformTarball,
    ],
    workspace,
  );
  const modules = join(workspace, "node_modules");
  const pkg = await Bun.file(join(modules, "aegeus", "package.json")).json();
  if (pkg.type !== "module" || pkg.bin.aegeus !== "bin/aegeus.js")
    throw new Error("Expected the ESM launcher in the packed manifest");
  const aegeus =
    process.platform === "win32"
      ? ["node", join(modules, "aegeus", pkg.bin.aegeus)]
      : [join(modules, ".bin", "aegeus")];

  const version = run([...aegeus, "--version"], workspace).trim();
  if (version !== `aegeus ${rootPackage.version}`)
    throw new Error(`Unexpected version: ${version}`);

  const html = join(workspace, "report.html");
  run([...aegeus, "report", ROOT, "--no-cache", "-q", "-o", html], workspace);
  const png = join(workspace, "dirs.png");
  run(
    [
      ...aegeus,
      "report",
      ROOT,
      "--no-cache",
      "-q",
      "--format",
      "png",
      "--chart",
      "dirs",
      "-o",
      png,
    ],
    workspace,
  );
  for (const file of [html, png]) {
    if (!existsSync(file)) throw new Error(`Report was not written: ${file}`);
  }
  await rm(join(modules, hostPackage), { recursive: true });
  const missing = Bun.spawnSync([...aegeus, "--version"], {
    cwd: workspace,
    stderr: "pipe",
  });
  if (
    missing.exitCode !== 1 ||
    !missing.stderr.toString().includes(`the package ${hostPackage} is missing`)
  )
    throw new Error(
      "Missing platform package did not produce the expected diagnostic",
    );
  console.log(
    `${version}: launcher, HTML report and PNG report work on ${hostPackage}`,
  );
} finally {
  await rm(workspace, { recursive: true, force: true });
}
