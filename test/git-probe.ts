import { openRepository } from "../src/git";

await using repo = await openRepository(process.argv[2]);
const head = await repo.resolve("HEAD");
const commit = await repo.commits().first();
console.log(JSON.stringify({ head, commit: commit?.oid }));
