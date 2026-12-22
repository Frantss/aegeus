select author_commit, line_count
from blame_lines
where commit_oid = :commitOid
  and path_id = :pathId
  and ignore_whitespace = :ignoreWhitespace
order by author_commit;
