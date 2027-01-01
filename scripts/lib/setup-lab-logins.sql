-- What each module's two database roles reach, whose its tables are, and what the platform's own role reaches
-- (ADR 0153 §10), one line each. scripts/test-setup-servers.sh, `back`, asks it as the superuser, with the
-- modules' ids in :modules. It says `all` or `none` only of every table and every right at once.
with role as (
  select id, kind, r.oid as at, r.rolcanlogin as signs_in
  from unnest(string_to_array(:'modules', ',')) as id
  cross join unnest(array['module', 'tables']) as kind
  left join pg_roles r on r.rolname = current_database() || '_' || kind || '_' || id
), stored as (
  select c.oid as at, c.relowner as owner, m.id as module
  from pg_class c left join unnest(string_to_array(:'modules', ',')) as m(id)
    on starts_with(c.relname, replace(m.id, '-', '_') || '_')
  where c.relkind in ('r', 'p', 'v', 'm') and c.relnamespace = 'public'::regnamespace
), reach as (
  select r.at as role, r.id, r.id is not distinct from s.module as own, s.module is not null as of_a_module,
    has_table_privilege(r.at, s.at, 'SELECT') and has_table_privilege(r.at, s.at, 'INSERT')
      and has_table_privilege(r.at, s.at, 'UPDATE') and has_table_privilege(r.at, s.at, 'DELETE') as full_use,
    has_table_privilege(r.at, s.at, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') as any_use
  from (select at, id from role where at is not null
    union all select oid, null from pg_roles where rolname = current_database() || '_runtime') r
  cross join stored s
), told as (
  select role, id,
    case when bool_and(full_use) filter (where own) then 'all'
      when not bool_or(any_use) filter (where own) then 'none' else 'some' end as own,
    case when not bool_or(any_use) filter (where not own) then 'none' else 'some' end as others,
    case when bool_and(full_use) filter (where of_a_module) then 'all'
      when not bool_or(any_use) filter (where of_a_module) then 'none' else 'some' end as of_modules
  from reach group by role, id
), described as (
  select r.id, r.kind, r.at,
    case when r.signs_in then 'signs in' else 'does not sign in' end
    || ', connects to ' || (select coalesce(string_agg(d.datname, ' and ' order by d.datname), 'nothing') from pg_database d
        where d.datallowconn and has_database_privilege(r.at, d.oid, 'CONNECT'))
    || ', ' || t.own || ' of its own tables, ' || t.others || ' of the others' as reaches,
    (select count(*) from pg_shdepend where refclassid = 'pg_authid'::regclass and refobjid = r.at and deptype = 'o'
      and (r.kind = 'module' or dbid in (0, (select oid from pg_database where datname = current_database())))) as objects
  from role r left join told t on t.role = r.at
)
select 'platform: ' || of_modules || ' of the modules'' tables' from told where id is null
union all
select id || ': ' || case when at is null then 'no login' else reaches || ', ' || objects || ' objects, '
  || (select count(*) from pg_auth_members where at in (member, roleid)) || ' memberships' end
from described where kind = 'module'
union all
-- What a database that was kept aside still belongs to such a role is not counted: nobody can connect to it.
select id || '''s tables: of ' || (select coalesce(string_agg(distinct pg_get_userbyid(owner), ' and '), 'nobody')
    from stored where module = id) || case when at is null then ', no role of its own' else '; its role ' || reaches
  || ', owns ' || case when objects > 0 then 'something' else 'nothing' end
  || ', ' || (select count(*) from pg_auth_members where member = at) || ' memberships, given to '
  || (select coalesce(string_agg(pg_get_userbyid(member), ' and '), 'nobody') from pg_auth_members where roleid = at) end
from described where kind = 'tables'
order by 1;
