with recursive
start(tip) as (
  select :tip::text as tip
),
chain(commit_oid) as (
  select tip
  from start
  union
  select parents.parent_oid
  from chain
  join commit_parents as parents
    on parents.commit_oid = chain.commit_oid
   and parents.position = 0
),
bounds(total) as (
  select count(*) as total
  from chain
),
ordered(commit_oid, depth) as (
  select tip, 0
  from start
  union all
  select parents.parent_oid, ordered.depth + 1
  from ordered
  join commit_parents as parents
    on parents.commit_oid = ordered.commit_oid
   and parents.position = 0
  cross join bounds
  where ordered.depth < bounds.total
)
select ordered.commit_oid, paths.path
from ordered
join commit_changes on commit_changes.commit_oid = ordered.commit_oid
join paths on paths.id = commit_changes.path_id
order by ordered.depth desc, paths.path;
