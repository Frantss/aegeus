select exists(
  select 1 from blame_files
  where commit_oid = :commitOid
    and path_id = :pathId
    and ignore_whitespace = :ignoreWhitespace
) as present;
