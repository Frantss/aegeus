import { gitCli } from "./drivers/cli";
import type { GitDriver } from "./driver";
import { Repository } from "./repository";

export type * from "./driver";
export { Repository } from "./repository";
export { gitCli } from "./drivers/cli";
export { GitError } from "./drivers/process";

export async function openRepository(
  path = ".",
  { driver = gitCli() }: { driver?: GitDriver } = {},
): Promise<Repository> {
  return new Repository(await driver.open(path));
}
