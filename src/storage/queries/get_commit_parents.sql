select parent_oid
from commit_parents
where commit_oid = :commitOid
order by position;
