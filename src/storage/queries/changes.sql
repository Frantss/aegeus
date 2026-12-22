with recursive start(tip) as (
  select :tip::text
),
chain(commit_oid, depth, visited) as (
  select start.tip, 0, '|' || start.tip || '|'
  from start
  union all
  select parents.parent_oid, chain.depth + 1, chain.visited || parents.parent_oid || '|'
  from chain
  join commit_parents as parents
    on parents.commit_oid = chain.commit_oid
   and parents.position = 0
  where instr(chain.visited, '|' || parents.parent_oid || '|') = 0
)
select chain.commit_oid, paths.path
from chain
join commit_changes on commit_changes.commit_oid = chain.commit_oid
join paths on paths.id = commit_changes.path_id
order by chain.depth desc, paths.path;
