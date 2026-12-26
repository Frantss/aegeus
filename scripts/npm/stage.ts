import { chmod, copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import rootPackage from "../../package.json" with { type: "json" };
import { buildBinary } from "../build";
import {
  binaryFileName,
  findPlatform,
  HOST_KEY,
  PLATFORMS,
  platformPackageName,
} from "./platforms";

const ROOT = join(import.meta.dir, "..", "..");
const OUTPUT = join(ROOT, "dist", "npm");

const SHARED_FIELDS = {
  version: rootPackage.version,
  description:
    "Repository intelligence: how code survives and changes over time.",
  license: rootPackage.license,
  homepage: "https://source.tanstack.com/@frantss/aegeus#readme",
  bugs: { url: "https://source.tanstack.com/@frantss/aegeus/issues" },
  publishConfig: { access: "public" },
  repository: {
    type: "git",
    url: "git+https://source.tanstack.com/@frantss/aegeus.git",
  },
};

async function writePackage(
  directory: string,
  manifest: Record<string, unknown>,
): Promise<void> {
  await rm(directory, { recursive: true, force: true });
  await mkdir(join(directory, "bin"), { recursive: true });
  await writeFile(
    join(directory, "package.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  await copyFile(join(ROOT, "LICENSE"), join(directory, "LICENSE"));
  await copyFile(join(ROOT, "README.md"), join(directory, "README.md"));
}

async function stagePlatform(key = HOST_KEY): Promise<string> {
  const platform = findPlatform(key);
  const name = platformPackageName(platform);
  const directory = join(OUTPUT, name.replace("@aegeus/", ""));
  await writePackage(directory, {
    name,
    ...SHARED_FIELDS,
    os: [platform.os],
    cpu: [platform.cpu],
    ...(platform.os === "linux" ? { libc: ["glibc"] } : {}),
    files: ["bin"],
    preferUnplugged: true,
  });
  const binary = join(directory, "bin", binaryFileName(platform));
  await buildBinary(binary, platform);
  await chmod(binary, 0o755);
  return directory;
}

async function stageMain(): Promise<string> {
  const directory = join(OUTPUT, "aegeus");
  await writePackage(directory, {
    name: "aegeus",
    ...SHARED_FIELDS,
    type: "module",
    bin: { aegeus: "bin/aegeus.js" },
    files: ["bin"],
    engines: { node: ">=18" },
    optionalDependencies: Object.fromEntries(
      PLATFORMS.map((platform) => [
        platformPackageName(platform),
        rootPackage.version,
      ]),
    ),
  });
  const launcher = join(directory, "bin", "aegeus.js");
  await copyFile(join(import.meta.dir, "launcher.js"), launcher);
  await chmod(launcher, 0o755);
  return directory;
}

const target = process.argv[2];
if (target === "platform") console.log(await stagePlatform(process.argv[3]));
else if (target === "main") console.log(await stageMain());
else {
  console.error("Usage: bun scripts/npm/stage.ts platform [<os>-<cpu>] | main");
  process.exit(1);
}
