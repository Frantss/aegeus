pragma application_id = 1414022483;
pragma user_version = 1;

create table commits (
  oid text primary key,
  author_name text not null,
  author_email text not null,
  authored_at integer not null,
  committed_at integer not null
) strict;

create table commit_parents (
  commit_oid text not null references commits(oid) on delete cascade,
  position integer not null check (position >= 0),
  parent_oid text not null,
  primary key (commit_oid, position)
) strict, without rowid;

create table paths (
  id integer primary key,
  path text not null unique
) strict;

create table change_sets (
  commit_oid text primary key references commits(oid) on delete cascade
) strict, without rowid;

create table commit_changes (
  commit_oid text not null references commits(oid) on delete cascade,
  path_id integer not null references paths(id),
  primary key (commit_oid, path_id)
) strict, without rowid;

create table blame_files (
  commit_oid text not null references commits(oid) on delete cascade,
  path_id integer not null references paths(id),
  ignore_whitespace integer not null check (ignore_whitespace in (0, 1)),
  primary key (commit_oid, path_id, ignore_whitespace)
) strict, without rowid;

create table blame_lines (
  commit_oid text not null,
  path_id integer not null,
  ignore_whitespace integer not null check (ignore_whitespace in (0, 1)),
  author_commit text not null,
  line_count integer not null check (line_count >= 0),
  primary key (commit_oid, path_id, ignore_whitespace, author_commit),
  foreign key (commit_oid, path_id, ignore_whitespace)
    references blame_files(commit_oid, path_id, ignore_whitespace)
    on delete cascade
) strict, without rowid;
