select oid, author_name, author_email, authored_at, committed_at
from commits
where oid = :oid;
