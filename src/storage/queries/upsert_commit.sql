insert into commits (oid, author_name, author_email, authored_at, committed_at)
values (:oid, :authorName, :authorEmail, :authoredAt, :committedAt)
on conflict(oid) do update set
  author_name = excluded.author_name,
  author_email = excluded.author_email,
  authored_at = excluded.authored_at,
  committed_at = excluded.committed_at;
