// One small wrapper over Postgres. With DATABASE_URL it uses that server; without it, an embedded Postgres for local work.
export async function openDb({ url = process.env.DATABASE_URL, dir = process.env.LOCAL_DB || './.localdb' } = {}) {
  if (url) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: url, max: 8, idleTimeoutMillis: 20000 });
    pool.on('error', e => console.error('db pool', e.message));
    return {
      q: async (s, p = []) => (await pool.query(s, p)).rows,
      exec: s => pool.query(s),
      tx: async fn => {
        const c = await pool.connect();
        try { await c.query('begin'); const r = await fn(async (s, p = []) => (await c.query(s, p)).rows); await c.query('commit'); return r; }
        catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
      },
      close: () => pool.end()
    };
  }
  if (process.env.NODE_ENV === 'production') throw new Error('DATABASE_URL is not set');
  const { PGlite } = await import('@electric-sql/pglite');
  const db = dir === 'memory' ? new PGlite() : new PGlite(dir);
  return {
    q: async (s, p = []) => (await db.query(s, p)).rows,
    exec: s => db.exec(s),
    tx: fn => db.transaction(t => fn(async (s, p = []) => (await t.query(s, p)).rows)),
    close: () => db.close()
  };
}

export const SCHEMA = `
create table if not exists users(
  id uuid primary key default gen_random_uuid(), name text not null, code_hash text unique, created_at timestamptz not null default now(), deleted_at timestamptz);
create table if not exists sessions(
  token_hash text primary key, user_id uuid not null references users(id) on delete cascade, created_at timestamptz not null default now());
create index if not exists sessions_user on sessions(user_id);
create table if not exists groups(
  id uuid primary key default gen_random_uuid(), name text not null, invite text not null unique, created_at timestamptz not null default now());
create table if not exists members(
  group_id uuid not null references groups(id) on delete cascade, user_id uuid not null references users(id) on delete cascade,
  role text not null default 'member', muted boolean not null default false, joined_at timestamptz not null default now(), seen_at timestamptz not null default now(),
  primary key(group_id, user_id));
create index if not exists members_user on members(user_id);
create table if not exists posts(
  id uuid primary key default gen_random_uuid(), group_id uuid not null references groups(id) on delete cascade, user_id uuid references users(id) on delete cascade,
  kind text not null default 'post', body text not null default '', ref uuid, created_at timestamptz not null default now());
create index if not exists posts_group on posts(group_id, created_at desc);
create table if not exists comments(
  id uuid primary key default gen_random_uuid(), post_id uuid not null references posts(id) on delete cascade, user_id uuid not null references users(id) on delete cascade,
  body text not null, created_at timestamptz not null default now());
create index if not exists comments_post on comments(post_id, created_at);
create table if not exists likes(
  post_id uuid not null references posts(id) on delete cascade, user_id uuid not null references users(id) on delete cascade, primary key(post_id, user_id));
create table if not exists games(
  id uuid primary key default gen_random_uuid(), slug text unique, group_id uuid references groups(id) on delete cascade, author_id uuid references users(id) on delete cascade,
  title text not null, kind text not null, questions jsonb not null, created_at timestamptz not null default now());
create table if not exists rounds(
  id uuid primary key default gen_random_uuid(), game_id uuid not null references games(id) on delete cascade, group_id uuid not null references groups(id) on delete cascade,
  started_by uuid references users(id) on delete set null, ends_at timestamptz not null, status text not null default 'open', result jsonb, created_at timestamptz not null default now());
create index if not exists rounds_open on rounds(status, ends_at);
create unique index if not exists rounds_one_open on rounds(group_id, game_id) where status = 'open';
create table if not exists answers(
  round_id uuid not null references rounds(id) on delete cascade, user_id uuid not null references users(id) on delete cascade, answers jsonb not null, created_at timestamptz not null default now(),
  primary key(round_id, user_id));
create table if not exists plans(
  id uuid primary key default gen_random_uuid(), group_id uuid not null references groups(id) on delete cascade, host_id uuid not null references users(id) on delete cascade,
  activity text not null, title text not null default '', starts_at timestamptz not null, area text not null, place text not null default '', note text not null default '',
  need int not null, scope text not null default 'fof', status text not null default 'open', created_at timestamptz not null default now());
create index if not exists plans_time on plans(starts_at);
create table if not exists plan_people(
  plan_id uuid not null references plans(id) on delete cascade, user_id uuid not null references users(id) on delete cascade,
  status text not null, outside boolean not null default false, came boolean, at timestamptz not null default now(), primary key(plan_id, user_id));
create table if not exists push_subs(
  endpoint text primary key, user_id uuid not null references users(id) on delete cascade, keys jsonb not null, created_at timestamptz not null default now());
create table if not exists blocks(
  user_id uuid not null references users(id) on delete cascade, blocked_id uuid not null references users(id) on delete cascade, primary key(user_id, blocked_id));
create table if not exists reports(
  id uuid primary key default gen_random_uuid(), by_id uuid references users(id) on delete set null, about_id uuid references users(id) on delete set null,
  what text not null, reason text not null, created_at timestamptz not null default now());
create table if not exists visits(
  user_id uuid not null references users(id) on delete cascade, day date not null, primary key(user_id, day));
create table if not exists settings(key text primary key, value jsonb not null);
`;
