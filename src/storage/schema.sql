pragma application_id = 1414022483;
pragma user_version = 2;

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
