import { Database } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";
import { migrate } from "reylo";
import type { Commit } from "../git";
import changesQuery from "./queries/changes.sql";
import deleteBlameLines from "./queries/delete_blame_lines.sql";
import deleteCommitChanges from "./queries/delete_commit_changes.sql";
import deleteCommitParents from "./queries/delete_commit_parents.sql";
import getBlameLines from "./queries/get_blame_lines.sql";
import getCommitQuery from "./queries/get_commit.sql";
import getCommitParents from "./queries/get_commit_parents.sql";
import getPathQuery from "./queries/get_path.sql";
import hasBlameFile from "./queries/has_blame_file.sql";
import hasChangesQuery from "./queries/has_changes.sql";
import insertBlameLine from "./queries/insert_blame_line.sql";
import insertCommitChange from "./queries/insert_commit_change.sql";
import insertCommitParent from "./queries/insert_commit_parent.sql";
import internPath from "./queries/intern_path.sql";
import schemaState from "./queries/schema_state.sql";
import upsertBlameFile from "./queries/upsert_blame_file.sql";
import upsertChangeSet from "./queries/upsert_change_set.sql";
import upsertCommit from "./queries/upsert_commit.sql";

const EXPECTED_USER_VERSION = 1;
const EXPECTED_APPLICATION_ID = 1414022483;

export interface ChangePath {
  readonly commit: string;
  readonly path: string;
}

export class Store implements AsyncDisposable {
  private closed = false;

  constructor(private readonly database: Database) {}

  putCommits(commits: Iterable<Commit>): void {
    this.assertOpen();
    this.database
      .transaction(() => {
        for (const commit of commits) {
          const authoredAt = timestamp(commit.authoredAt, "authoredAt");
          const committedAt = timestamp(commit.committedAt, "committedAt");
          upsertCommit.runSync(this.database, {
            oid: commit.oid,
            authorName: commit.author.name,
            authorEmail: commit.author.email,
            authoredAt,
            committedAt,
          });
          deleteCommitParents.runSync(this.database, {
            commitOid: commit.oid,
          });
          for (const [position, parentOid] of commit.parents.entries()) {
            insertCommitParent.runSync(this.database, {
              commitOid: commit.oid,
              position,
              parentOid,
            });
          }
        }
      })
      .immediate();
  }

  getCommit(oid: string): Commit | undefined {
    this.assertOpen();
    const row = getCommitQuery.runSync(this.database, { oid });
    if (row == null) return undefined;
    const parents = getCommitParents
      .runSync(this.database, { commitOid: oid })
      .map((parent) => parent.parent_oid);
    return {
      oid: row.oid,
      parents,
      author: { name: row.author_name, email: row.author_email },
      authoredAt: new Date(row.authored_at),
      committedAt: new Date(row.committed_at),
    };
  }

  putChanges(rows: Iterable<{ commit: string; paths: string[] }>): void {
    this.assertOpen();
    this.database
      .transaction(() => {
        for (const { commit, paths } of rows) {
          deleteCommitChanges.runSync(this.database, { commitOid: commit });
          upsertChangeSet.runSync(this.database, { commitOid: commit });
          for (const path of new Set(paths)) {
            const pathId = this.internPath(path);
            insertCommitChange.runSync(this.database, {
              commitOid: commit,
              pathId,
            });
          }
        }
      })
      .immediate();
  }

  hasChanges(commit: string): boolean {
    this.assertOpen();
    const row = hasChangesQuery.runSync(this.database, { commitOid: commit });
    return row.present;
  }

  changes(tip: string): Iterable<ChangePath> {
    this.assertOpen();
    return changesQuery
      .runSync(this.database, { tip })
      .map((row) => ({ commit: row.commit_oid, path: row.path }));
  }

  getBlame(
    commit: string,
    path: string,
    ignoreWhitespace: boolean,
  ): Map<string, number> | undefined {
    this.assertOpen();
    const pathRow = getPathQuery.runSync(this.database, { path });
    if (pathRow == null) return undefined;
    const pathId = pathRow.id;
    const whitespace = ignoreWhitespace ? 1 : 0;
    const header = hasBlameFile.runSync(this.database, {
      commitOid: commit,
      pathId,
      ignoreWhitespace: whitespace,
    });
    if (!header.present) return undefined;
    const lines = new Map<string, number>();
    for (const row of getBlameLines.runSync(this.database, {
      commitOid: commit,
      pathId,
      ignoreWhitespace: whitespace,
    })) {
      lines.set(row.author_commit, row.line_count);
    }
    return lines;
  }

  putBlame(
    commit: string,
    path: string,
    ignoreWhitespace: boolean,
    lines: ReadonlyMap<string, number>,
  ): void {
    this.assertOpen();
    this.database
      .transaction(() => {
        const pathId = this.internPath(path);
        const whitespace = ignoreWhitespace ? 1 : 0;
        deleteBlameLines.runSync(this.database, {
          commitOid: commit,
          pathId,
          ignoreWhitespace: whitespace,
        });
        upsertBlameFile.runSync(this.database, {
          commitOid: commit,
          pathId,
          ignoreWhitespace: whitespace,
        });
        for (const [authorCommit, lineCount] of lines) {
          if (!Number.isSafeInteger(lineCount) || lineCount < 0) {
            throw new RangeError("Expected a nonnegative integer line count");
          }
          insertBlameLine.runSync(this.database, {
            commitOid: commit,
            pathId,
            ignoreWhitespace: whitespace,
            authorCommit,
            lineCount,
          });
        }
      })
      .immediate();
  }

  [Symbol.asyncDispose](): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.database.close();
    }
    return Promise.resolve();
  }

  private internPath(path: string): number {
    const row = internPath.runSync(this.database, { path });
    if (row == null) throw new Error("Failed to intern path");
    return row.id;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("Store is closed");
  }
}

function timestamp(date: Date, field: string): number {
  const value = date.getTime();
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`Commit ${field} is not a valid timestamp`);
  }
  return value;
}

function assertCompatibleExistingDatabase(path: string): void {
  if (path === "" || path === ":memory:" || !existsSync(path)) return;
  let size: number;
  try {
    size = statSync(path).size;
  } catch (error) {
    throw new Error(`Refusing to open ${path}: cannot inspect the file`, {
      cause: error,
    });
  }
  if (size === 0) return;
  let state: ReturnType<typeof schemaState.runSync>[number] | undefined;
  try {
    const probe = new Database(path, { readonly: true });
    try {
      state = schemaState.runSync(probe)[0];
    } finally {
      probe.close();
    }
  } catch (error) {
    throw new Error(`Refusing to open ${path}: not a SQLite database`, {
      cause: error,
    });
  }
  if (state === undefined) {
    throw new Error(`Refusing to open ${path}: cannot read database state`);
  }
  const userVersion = state.user_version;
  const applicationId = state.application_id;
  if (typeof userVersion !== "number" || typeof applicationId !== "number") {
    throw new Error(`Refusing to open ${path}: cannot read database state`);
  }
  if (applicationId !== EXPECTED_APPLICATION_ID) {
    throw new Error(
      `Refusing to open ${path}: not a Theseus store (application_id ${applicationId})`,
    );
  }
  if (userVersion > EXPECTED_USER_VERSION) {
    throw new Error(
      `Unsupported store schema version ${userVersion} in ${path}`,
    );
  }
  if (state.migration_table_count === 0) {
    throw new Error(
      `Refusing to open ${path}: Theseus migration history is missing`,
    );
  }
}

export async function openStore(path: string): Promise<Store> {
  assertCompatibleExistingDatabase(path);
  const database = new Database(path);
  try {
    database.exec("PRAGMA busy_timeout = 5000");
    database.exec("PRAGMA foreign_keys = ON");
    await migrate(database);
    database.exec("PRAGMA foreign_keys = ON");
    const state = schemaState.runSync(database)[0];
    if (
      state === undefined ||
      state.user_version !== EXPECTED_USER_VERSION ||
      state.application_id !== EXPECTED_APPLICATION_ID
    ) {
      throw new Error(
        `Unsupported store schema: expected user_version ${EXPECTED_USER_VERSION} and application_id ${EXPECTED_APPLICATION_ID}`,
      );
    }
    return new Store(database);
  } catch (error) {
    database.close();
    throw error;
  }
}
