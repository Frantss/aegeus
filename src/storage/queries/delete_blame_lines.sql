delete from blame_lines
where commit_oid = :commitOid
  and path_id = :pathId
  and ignore_whitespace = :ignoreWhitespace;
