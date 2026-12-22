insert into change_sets (commit_oid)
values (:commitOid)
on conflict(commit_oid) do nothing;
