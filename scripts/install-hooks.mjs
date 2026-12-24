import { execSync } from "node:child_process";
import { existsSync } from "node:fs";

if (process.env.CI || process.env.LEFTHOOK === "0" || !existsSync(".git"))
  process.exit(0);

const hooksPath = execSync('git config --default "" --get core.hooksPath', {
  encoding: "utf8",
}).trim();
if (!hooksPath) {
  execSync("lefthook install", { stdio: "inherit" });
}
