insert into blame_files (commit_oid, path_id, ignore_whitespace)
values (:commitOid, :pathId, :ignoreWhitespace)
on conflict(commit_oid, path_id, ignore_whitespace) do nothing;
