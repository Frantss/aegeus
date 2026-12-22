insert into paths (path)
values (:path)
on conflict(path) do update set path = excluded.path
returning id;
