select
  user_version,
  application_id,
  (
    select count(*)
    from sqlite_schema
    where type = 'table'
      and name = '__reylo_migrations'
  ) as migration_table_count
from pragma_user_version, pragma_application_id;
