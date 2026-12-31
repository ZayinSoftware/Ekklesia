-- What each module's database login reaches, and the role that the platform itself uses (ADR 0153 §10), one line
-- each. scripts/test-setup-servers.sh, `back`, asks it as the superuser, with the modules' ids in :modules.
-- It says `all` or `none` only of every table and every right at once, and otherwise how many.
with module as (
  select id, r.oid as role, r.rolcanlogin as signs_in
  from unnest(string_to_array(:'modules', ',')) as id
  left join pg_roles r on r.rolname = current_database() || '_module_' || id
), stored as (
  select c.oid as at, m.id as module
  from pg_class c left join module m on starts_with(c.relname, replace(m.id, '-', '_') || '_')
  where c.relkind in ('r', 'p', 'v', 'm') and c.relnamespace = 'public'::regnamespace
), reach as (
  select r.role, r.name, s.at, r.name is not distinct from s.module as own, s.module is not null as of_a_module,
    has_table_privilege(r.role, s.at, 'SELECT') and has_table_privilege(r.role, s.at, 'INSERT')
      and has_table_privilege(r.role, s.at, 'UPDATE') and has_table_privilege(r.role, s.at, 'DELETE') as full_use,
    has_table_privilege(r.role, s.at, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') as any_use
  from (select role, id as name from module where role is not null
    union all select oid, null from pg_roles where rolname = current_database() || '_runtime') r
  cross join stored s
), told as (
  select role, name,
    case when bool_and(full_use) filter (where own) then 'all'
      when not bool_or(any_use) filter (where own) then 'none' else 'some' end as own,
    case when not bool_or(any_use) filter (where not own) then 'none' else 'some' end as others,
    case when bool_and(full_use) filter (where of_a_module) then 'all'
      when not bool_or(any_use) filter (where of_a_module) then 'none' else 'some' end as of_modules
  from reach group by role, name
)
select 'platform: ' || of_modules || ' of the modules'' tables' from told where name is null
union all
select m.id || ': ' || case when m.role is null then 'no login' else
  case when m.signs_in then 'signs in' else 'does not sign in' end
  || ', connects to ' || (select coalesce(string_agg(d.datname, ' and ' order by d.datname), 'nothing') from pg_database d
      where d.datallowconn and has_database_privilege(m.role, d.oid, 'CONNECT'))
  || ', ' || t.own || ' of its own tables, ' || t.others || ' of the others, '
  || (select count(*) from pg_shdepend where refclassid = 'pg_authid'::regclass and refobjid = m.role and deptype = 'o')
  || ' objects, ' || (select count(*) from pg_auth_members where m.role in (member, roleid)) || ' memberships' end
from module m left join told t on t.role = m.role
order by 1;
