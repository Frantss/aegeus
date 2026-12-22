import { Database, type Statement } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";
import type { Commit } from "../git";

const EXPECTED_USER_VERSION = 2;
const EXPECTED_APPLICATION_ID = 1414022483;

const SCHEMA_SQL = `
pragma application_id = ${EXPECTED_APPLICATION_ID};
pragma user_version = ${EXPECTED_USER_VERSION};

create table if not exists commits (
  id integer primary key,
  oid text not null unique,
  author_name text not null,
  author_email text not null,
  authored_at integer not null,
  committed_at integer not null
) strict;

create table if not exists commit_parents (
  commit_id integer not null references commits(id) on delete cascade,
  position integer not null check (position >= 0),
  parent_oid text not null,
  primary key (commit_id, position)
) strict, without rowid;

create table if not exists paths (
  id integer primary key,
  path text not null unique
) strict;

create table if not exists oids (
  id integer primary key,
  oid text not null unique
) strict;

create table if not exists change_sets (
  commit_id integer primary key references commits(id) on delete cascade
) strict, without rowid;

create table if not exists commit_changes (
  commit_id integer not null references commits(id) on delete cascade,
  path_id integer not null references paths(id),
  primary key (commit_id, path_id)
) strict, without rowid;

create table if not exists blame_files (
  commit_id integer not null references commits(id) on delete cascade,
  path_id integer not null references paths(id),
  ignore_whitespace integer not null check (ignore_whitespace in (0, 1)),
  payload blob not null,
  primary key (commit_id, path_id, ignore_whitespace)
) strict, without rowid;
`;

export interface ChangePath {
  readonly commit: string;
  readonly path: string;
}

export interface BlameEntry {
  readonly commit: string;
  readonly path: string;
  readonly ignoreWhitespace: boolean;
  readonly lines: ReadonlyMap<string, number>;
}

interface CommitRow {
  id: number;
  oid: string;
  author_name: string;
  author_email: string;
  authored_at: number;
  committed_at: number;
}

export class Store implements AsyncDisposable {
  private closed = false;
  private readonly commitIdCache = new Map<string, number>();
  private readonly pathIdCache = new Map<string, number>();
  private readonly oidToIdCache = new Map<string, number>();
  private readonly idToOidCache = new Map<number, string>();

  private readonly stmtGetCommit: Statement<CommitRow, [string]>;
  private readonly stmtGetCommitId: Statement<{ id: number }, [string]>;
  private readonly stmtUpsertCommit: Statement<
    { id: number },
    [string, string, string, number, number]
  >;
  private readonly stmtDeleteCommitParents: Statement<void, [number]>;
  private readonly stmtInsertCommitParent: Statement<
    void,
    [number, number, string]
  >;
  private readonly stmtGetCommitParents: Statement<
    { parent_oid: string },
    [number]
  >;
  private readonly stmtInternPath: Statement<{ id: number }, [string]>;
  private readonly stmtGetPath: Statement<{ id: number }, [string]>;
  private readonly stmtInternOid: Statement<{ id: number }, [string]>;
  private readonly stmtGetOidById: Statement<{ oid: string }, [number]>;
  private readonly stmtDeleteCommitChanges: Statement<void, [number]>;
  private readonly stmtUpsertChangeSet: Statement<void, [number]>;
  private readonly stmtInsertCommitChange: Statement<void, [number, number]>;
  private readonly stmtHasChanges: Statement<{ present: number }, [string]>;
  private readonly stmtChanges: Statement<
    { commit_oid: string; path: string },
    [string]
  >;
  private readonly stmtUpsertBlame: Statement<
    void,
    [number, number, number, Uint8Array]
  >;
  private readonly stmtGetBlame: Statement<
    { payload: Uint8Array },
    [number, number, number]
  >;
  private readonly stmtGetBlamesForCommit: Statement<
    { path: string; payload: Uint8Array },
    [number, number]
  >;
  private readonly stmtHasBlameForCommit: Statement<
    { present: number },
    [number, number]
  >;

  constructor(private readonly database: Database) {
    this.stmtGetCommit = database.query(
      "select id, oid, author_name, author_email, authored_at, committed_at from commits where oid = ?",
    );
    this.stmtGetCommitId = database.query(
      "select id from commits where oid = ?",
    );
    this.stmtUpsertCommit = database.query(
      `insert into commits (oid, author_name, author_email, authored_at, committed_at)
       values (?, ?, ?, ?, ?)
       on conflict(oid) do update set
         author_name = excluded.author_name,
         author_email = excluded.author_email,
         authored_at = excluded.authored_at,
         committed_at = excluded.committed_at
       returning id`,
    );
    this.stmtDeleteCommitParents = database.query(
      "delete from commit_parents where commit_id = ?",
    );
    this.stmtInsertCommitParent = database.query(
      "insert into commit_parents (commit_id, position, parent_oid) values (?, ?, ?)",
    );
    this.stmtGetCommitParents = database.query(
      "select parent_oid from commit_parents where commit_id = ? order by position",
    );
    this.stmtInternPath = database.query(
      "insert into paths (path) values (?) on conflict(path) do update set path = excluded.path returning id",
    );
    this.stmtGetPath = database.query("select id from paths where path = ?");
    this.stmtInternOid = database.query(
      "insert into oids (oid) values (?) on conflict(oid) do update set oid = excluded.oid returning id",
    );
    this.stmtGetOidById = database.query("select oid from oids where id = ?");
    this.stmtDeleteCommitChanges = database.query(
      "delete from commit_changes where commit_id = ?",
    );
    this.stmtUpsertChangeSet = database.query(
      "insert into change_sets (commit_id) values (?) on conflict(commit_id) do nothing",
    );
    this.stmtInsertCommitChange = database.query(
      "insert into commit_changes (commit_id, path_id) values (?, ?)",
    );
    this.stmtHasChanges = database.query(
      "select exists(select 1 from change_sets cs join commits c on c.id = cs.commit_id where c.oid = ?) as present",
    );
    this.stmtChanges = database.query(
      `with recursive chain(depth, commit_id, commit_oid) as (
         select 0, c.id, c.oid from commits c where c.oid = ?
         union all
         select ch.depth + 1, p.id, p.oid
         from chain ch
         join commit_parents cp on cp.commit_id = ch.commit_id and cp.position = 0
         join commits p on p.oid = cp.parent_oid
       )
       select ch.commit_oid, pa.path
       from chain ch
       join commit_changes cc on cc.commit_id = ch.commit_id
       join paths pa on pa.id = cc.path_id
       order by ch.depth desc, pa.path asc`,
    );
    this.stmtUpsertBlame = database.query(
      `insert into blame_files (commit_id, path_id, ignore_whitespace, payload)
       values (?, ?, ?, ?)
       on conflict(commit_id, path_id, ignore_whitespace) do update set payload = excluded.payload`,
    );
    this.stmtGetBlame = database.query(
      "select payload from blame_files where commit_id = ? and path_id = ? and ignore_whitespace = ?",
    );
    this.stmtGetBlamesForCommit = database.query(
      "select p.path, bf.payload from blame_files bf join paths p on p.id = bf.path_id where bf.commit_id = ? and bf.ignore_whitespace = ?",
    );
    this.stmtHasBlameForCommit = database.query(
      "select 1 as present from blame_files where commit_id = ? and ignore_whitespace = ? limit 1",
    );
  }

  putCommits(commits: Iterable<Commit>): void {
    this.assertOpen();
    this.database
      .transaction(() => {
        for (const commit of commits) {
          const authoredAt = timestamp(commit.authoredAt, "authoredAt");
          const committedAt = timestamp(commit.committedAt, "committedAt");
          const row = this.stmtUpsertCommit.get(
            commit.oid,
            commit.author.name,
            commit.author.email,
            authoredAt,
            committedAt,
          );
          if (row === null) throw new Error("Failed to upsert commit");
          const commitId = row.id;
          this.commitIdCache.set(commit.oid, commitId);
          this.stmtDeleteCommitParents.run(commitId);
          for (let pos = 0; pos < commit.parents.length; pos++) {
            this.stmtInsertCommitParent.run(
              commitId,
              pos,
              commit.parents[pos]!,
            );
          }
        }
      })
      .immediate();
  }

  getCommit(oid: string): Commit | undefined {
    this.assertOpen();
    const row = this.stmtGetCommit.get(oid);
    if (row === null) return undefined;
    this.commitIdCache.set(oid, row.id);
    const parents = this.stmtGetCommitParents
      .all(row.id)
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
          const commitId = this.requireCommitId(commit);
          this.stmtDeleteCommitChanges.run(commitId);
          this.stmtUpsertChangeSet.run(commitId);
          for (const path of new Set(paths)) {
            const pathId = this.internPath(path);
            this.stmtInsertCommitChange.run(commitId, pathId);
          }
        }
      })
      .immediate();
  }

  hasChanges(commit: string): boolean {
    this.assertOpen();
    const row = this.stmtHasChanges.get(commit);
    return row !== null && row.present === 1;
  }

  changes(tip: string): Iterable<ChangePath> {
    this.assertOpen();
    return this.stmtChanges
      .all(tip)
      .map((row) => ({ commit: row.commit_oid, path: row.path }));
  }

  hasBlameForCommit(commit: string, ignoreWhitespace: boolean): boolean {
    this.assertOpen();
    const commitId = this.lookupCommitId(commit);
    if (commitId === undefined) return false;
    return (
      this.stmtHasBlameForCommit.get(commitId, ignoreWhitespace ? 1 : 0) !==
      null
    );
  }

  getBlamesForCommit(
    commit: string,
    ignoreWhitespace: boolean,
  ): Map<string, Map<string, number>> | undefined {
    this.assertOpen();
    const commitId = this.lookupCommitId(commit);
    if (commitId === undefined) return undefined;
    const rows = this.stmtGetBlamesForCommit.all(
      commitId,
      ignoreWhitespace ? 1 : 0,
    );
    if (rows.length === 0) return undefined;
    const result = new Map<string, Map<string, number>>();
    for (const row of rows) {
      result.set(row.path, this.decodeBlamePayload(row.payload));
    }
    return result;
  }

  getBlame(
    commit: string,
    path: string,
    ignoreWhitespace: boolean,
  ): Map<string, number> | undefined {
    this.assertOpen();
    const commitId = this.lookupCommitId(commit);
    if (commitId === undefined) return undefined;
    const pathId = this.lookupPathId(path);
    if (pathId === undefined) return undefined;
    const row = this.stmtGetBlame.get(
      commitId,
      pathId,
      ignoreWhitespace ? 1 : 0,
    );
    if (row === null) return undefined;
    return this.decodeBlamePayload(row.payload);
  }

  putBlames(entries: Iterable<BlameEntry>): void {
    this.assertOpen();
    this.database
      .transaction(() => {
        for (const entry of entries) {
          this.writeBlameEntry(entry);
        }
      })
      .immediate();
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
        this.writeBlameEntry({ commit, path, ignoreWhitespace, lines });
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

  private writeBlameEntry(entry: BlameEntry): void {
    const commitId = this.requireCommitId(entry.commit);
    const pathId = this.internPath(entry.path);
    const payload = this.encodeBlamePayload(entry.lines);
    this.stmtUpsertBlame.run(
      commitId,
      pathId,
      entry.ignoreWhitespace ? 1 : 0,
      payload,
    );
  }

  private encodeBlamePayload(lines: ReadonlyMap<string, number>): Uint8Array {
    const count = lines.size;
    if (count === 0) return new Uint8Array(0);
    const words = new Uint32Array(count * 2);
    let offset = 0;
    for (const [authorCommit, lineCount] of lines) {
      if (
        !Number.isSafeInteger(lineCount) ||
        lineCount < 0 ||
        lineCount > 0xffff_ffff
      ) {
        throw new RangeError("Expected a nonnegative integer line count");
      }
      words[offset++] = this.internOid(authorCommit);
      words[offset++] = lineCount;
    }
    return new Uint8Array(words.buffer, words.byteOffset, words.byteLength);
  }

  private decodeBlamePayload(payload: Uint8Array): Map<string, number> {
    const lines = new Map<string, number>();
    if (payload.byteLength === 0) return lines;
    const view = new DataView(
      payload.buffer,
      payload.byteOffset,
      payload.byteLength,
    );
    const count = payload.byteLength >>> 3;
    for (let i = 0; i < count; i++) {
      const oidId = view.getUint32(i * 8, true);
      const lineCount = view.getUint32(i * 8 + 4, true);
      const oid = this.resolveOid(oidId);
      lines.set(oid, lineCount);
    }
    return lines;
  }

  private lookupCommitId(oid: string): number | undefined {
    const cached = this.commitIdCache.get(oid);
    if (cached !== undefined) return cached;
    const row = this.stmtGetCommitId.get(oid);
    if (row === null) return undefined;
    this.commitIdCache.set(oid, row.id);
    return row.id;
  }

  private requireCommitId(oid: string): number {
    const id = this.lookupCommitId(oid);
    if (id === undefined) {
      throw new Error(`FOREIGN KEY constraint failed: unknown commit ${oid}`);
    }
    return id;
  }

  private lookupPathId(path: string): number | undefined {
    const cached = this.pathIdCache.get(path);
    if (cached !== undefined) return cached;
    const row = this.stmtGetPath.get(path);
    if (row === null) return undefined;
    this.pathIdCache.set(path, row.id);
    return row.id;
  }

  private internPath(path: string): number {
    const cached = this.pathIdCache.get(path);
    if (cached !== undefined) return cached;
    const row = this.stmtInternPath.get(path);
    if (row === null) throw new Error("Failed to intern path");
    this.pathIdCache.set(path, row.id);
    return row.id;
  }

  private internOid(oid: string): number {
    const cached = this.oidToIdCache.get(oid);
    if (cached !== undefined) return cached;
    const row = this.stmtInternOid.get(oid);
    if (row === null) throw new Error("Failed to intern oid");
    this.oidToIdCache.set(oid, row.id);
    this.idToOidCache.set(row.id, oid);
    return row.id;
  }

  private resolveOid(id: number): string {
    const cached = this.idToOidCache.get(id);
    if (cached !== undefined) return cached;
    const row = this.stmtGetOidById.get(id);
    if (row === null) throw new Error(`Unknown interned oid id ${id}`);
    this.idToOidCache.set(id, row.oid);
    this.oidToIdCache.set(row.oid, id);
    return row.oid;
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
  let userVersion: number | undefined;
  let applicationId: number | undefined;
  try {
    const probe = new Database(path, { readonly: true });
    try {
      const uv = probe.query("pragma user_version").get() as {
        user_version?: number;
      } | null;
      const aid = probe.query("pragma application_id").get() as {
        application_id?: number;
      } | null;
      userVersion = uv?.user_version;
      applicationId = aid?.application_id;
    } finally {
      probe.close();
    }
  } catch (error) {
    throw new Error(`Refusing to open ${path}: not a SQLite database`, {
      cause: error,
    });
  }
  if (typeof userVersion !== "number" || typeof applicationId !== "number") {
    throw new Error(`Refusing to open ${path}: cannot read database state`);
  }
  if (applicationId !== EXPECTED_APPLICATION_ID) {
    throw new Error(
      `Refusing to open ${path}: not a Theseus store (application_id ${applicationId})`,
    );
  }
  if (userVersion !== EXPECTED_USER_VERSION) {
    throw new Error(
      `Unsupported store schema version ${userVersion} in ${path}`,
    );
  }
}

export async function openStore(path: string): Promise<Store> {
  assertCompatibleExistingDatabase(path);
  const database = new Database(path);
  try {
    database.exec("PRAGMA busy_timeout = 5000");
    database.exec("PRAGMA synchronous = NORMAL");
    database.exec("PRAGMA foreign_keys = ON");
    database.exec(SCHEMA_SQL);
    const uv = database.query("pragma user_version").get() as {
      user_version?: number;
    } | null;
    const aid = database.query("pragma application_id").get() as {
      application_id?: number;
    } | null;
    if (
      uv?.user_version !== EXPECTED_USER_VERSION ||
      aid?.application_id !== EXPECTED_APPLICATION_ID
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
