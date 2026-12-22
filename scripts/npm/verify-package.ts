import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import rootPackage from "../../package.json" with { type: "json" };
import { PLATFORMS, platformPackageName } from "./platforms";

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

async function install(
  tarball: string,
  packageName: string,
  workspace: string,
): Promise<void> {
  const fileName = basename(tarball);
  const target = join("node_modules", packageName);
  await copyFile(tarball, join(workspace, fileName));
  await mkdir(join(workspace, target), { recursive: true });
  run(
    ["tar", "-xzf", fileName, "--strip-components=1", "-C", target],
    workspace,
  );
}

const host = PLATFORMS.find(
  (platform) =>
    platform.os === process.platform && platform.cpu === process.arch,
);
if (host === undefined)
  throw new Error(`Unsupported host ${process.platform}-${process.arch}`);
const hostPackage = platformPackageName(host);

const mainTarball = tarballPath("aegeus");
const platformTarball = tarballPath(hostPackage);

const workspace = await mkdtemp(join(tmpdir(), "aegeus-package-"));
try {
  await install(mainTarball, "aegeus", workspace);
  await install(platformTarball, hostPackage, workspace);
  const aegeus = [
    "node",
    join(workspace, "node_modules", "aegeus", "bin", "aegeus.cjs"),
  ];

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
  console.log(
    `${version}: launcher, HTML report and PNG report work on ${hostPackage}`,
  );
} finally {
  await rm(workspace, { recursive: true, force: true });
}
