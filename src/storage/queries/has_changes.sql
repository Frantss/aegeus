select exists(
  select 1 from change_sets where commit_oid = :commitOid
) as present;
