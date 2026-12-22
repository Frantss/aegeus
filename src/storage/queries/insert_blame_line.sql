insert into blame_lines (commit_oid, path_id, ignore_whitespace, author_commit, line_count)
values (:commitOid, :pathId, :ignoreWhitespace, :authorCommit, :lineCount);
