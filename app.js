import express from 'express';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { SCHEMA } from './db.js';
import { GAMES } from './games.js';
import { stats } from './stats.js';

export const FOF_AFTER_MIN = 30, ROUND_HOURS = 24, MIN_PLAYERS = 2, MAX_MEMBERS = 20;
const ACTIVITIES = ['Futbol', 'Okey', 'Nərd', 'Basketbol', 'Kino', 'Gəzinti', 'Stolüstü oyun', 'Başqa'];
const AREAS = ['Səbail', 'Yasamal', 'Nəsimi', 'Nərimanov', 'Xətai', 'Binəqədi', 'Nizami', 'Sabunçu', 'Suraxanı', 'Qaradağ', 'Xəzər', 'Pirallahı', 'Bakıdan kənar'];
const pub = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const sha = s => createHash('sha256').update(s).digest('hex');
const same = (a, b) => timingSafeEqual(Buffer.from(sha(String(a))), Buffer.from(sha(String(b))));
class Oops extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = (msg, status = 400) => { throw new Oops(status, msg); };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = v => typeof v === 'string' && UUID.test(v) ? v : bad('Tapılmadı', 404);
const text = (v, max, msg, min = 1) => { const s = typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b-\u001f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim() : ''; if (s.length < min) bad(msg); if (s.length > max) bad(`Ən çoxu ${max} simvol yazmaq olar`); return s; };
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const code = n => { let s = ''; while (s.length < n) for (const b of randomBytes(n)) if (b < 248 && s.length < n) s += ALPHA[b % 31]; return s; };
const clock = d => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Baku', hour: '2-digit', minute: '2-digit' }).format(new Date(d));

export async function createApp(db, { push = { key: '', send: async () => {} }, startCode, adminKey = '', secure = false, signupLimit = 30 } = {}) {
  await db.exec(SCHEMA);
  for (const g of GAMES) await db.q(`insert into games(slug, title, kind, questions) values($1,$2,$3,$4) on conflict(slug) do update set title = excluded.title`, [g.slug, g.title, g.kind, JSON.stringify(g.questions)]);
  const { q, tx } = db, app = express();
  app.disable('x-powered-by'); app.set('trust proxy', 1);

  // ---------- live updates and alerts
  const live = new Map();
  const tell = (ids, ev) => { for (const u of new Set(ids)) for (const r of live.get(u) || []) r.write(`data: ${JSON.stringify(ev)}\n\n`); };
  const memberIds = async g => (await q('select user_id from members where group_id = $1', [g])).map(r => r.user_id);
  const tellGroup = async g => tell(await memberIds(g), { g });
  const alert = (ids, msg) => { push.send(ids, msg).catch(e => console.error('alert', e.message)); };
  const alertGroup = async (g, except, msg) => alert((await q('select user_id from members where group_id = $1 and not muted and user_id <> all($2::uuid[])', [g, except])).map(r => r.user_id), msg);
  const tellPlan = async p => tell([...(await memberIds(p.group_id)), ...(await q('select user_id from plan_people where plan_id = $1', [p.id])).map(r => r.user_id)], { p: 1 });

  // ---------- closing games. A timer is set for the next one due, so an idle app leaves the database asleep.
  let timer;
  async function schedule() {
    clearTimeout(timer); const [r] = await q(`select min(ends_at) at from rounds where status = 'open'`);
    if (r?.at) { timer = setTimeout(() => closeDue().catch(e => console.error('close', e)), Math.min(2 ** 31 - 1, Math.max(500, new Date(r.at) - Date.now() + 500))); timer.unref?.(); }
  }
  async function closeRound(roundId) {
    const out = await tx(async t => {
      const [r] = await t(`select r.*, g.title, g.kind, g.questions from rounds r join games g on g.id = r.game_id where r.id = $1 and r.status = 'open' for update of r`, [roundId]);
      if (!r) return null;
      const a = await t('select user_id, answers from answers where round_id = $1 order by created_at', [roundId]);
      if (a.length < MIN_PLAYERS) { await t(`update rounds set status = 'failed' where id = $1`, [roundId]); return { r, a, done: false }; }
      const result = r.kind === 'quiz'
        ? { ranking: a.map(x => ({ u: x.user_id, s: r.questions.filter((k, i) => k.ok === x.answers[i]).length })).sort((x, y) => y.s - x.s), total: r.questions.length }
        : { votes: r.questions.map((k, i) => { const n = {}; a.forEach(x => { n[x.answers[i]] = (n[x.answers[i]] || 0) + 1; }); const m = Math.max(...Object.values(n)); return { t: k.t, top: Object.keys(n).filter(u => n[u] === m), m }; }), players: a.length };
      await t(`update rounds set status = 'done', result = $2 where id = $1`, [roundId, JSON.stringify(result)]);
      await t(`insert into posts(group_id, kind, ref) values($1, 'result', $2)`, [r.group_id, roundId]);
      return { r, a, done: true };
    });
    if (!out) return;
    const url = `/#qrup/${out.r.group_id}`;
    if (out.done) alert(out.a.map(x => x.user_id), { title: out.r.title, body: 'Nəticələr hazırdır', url });
    else if (out.r.started_by) alert([out.r.started_by], { title: out.r.title, body: 'Oyunçu çatmadı. Yenidən başlada bilərsən.', url });
    await tellGroup(out.r.group_id);
  }
  async function closeDue() { for (const r of await q(`select id from rounds where status = 'open' and ends_at <= now()`)) await closeRound(r.id); await schedule(); }

  // ---------- request basics
  app.use((req, res, next) => {
    res.set({ 'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'", 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' });
    if (secure) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  app.get('/healthz', (req, res) => res.send('ok'));
  app.get(['/', '/d/:code', '/admin'], (req, res) => res.set('Cache-Control', 'no-cache').sendFile(path.join(pub, req.path === '/admin' ? 'admin.html' : 'index.html')));
  app.use(express.static(pub, { index: false, setHeaders: (res, f) => res.set('Cache-Control', f.includes('fonts') ? 'public, max-age=31536000, immutable' : 'no-cache') }));

  const hits = new Map();
  const limit = (key, n, ms) => { const now = Date.now(), h = (hits.get(key) || []).filter(t => now - t < ms); if (h.length >= n) bad('Çox tez-tez cəhd edildi. Bir az gözlə.', 429); h.push(now); hits.set(key, h); if (hits.size > 5000) for (const [k, v] of hits) if (now - v.at(-1) > 36e5) hits.delete(k); };
  const api = express.Router();
  app.use('/api', api);
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // Other sites cannot send JSON here without permission, so this stops forged requests.
    if (req.method !== 'GET' && !req.is('application/json')) return res.status(415).json({ error: 'JSON lazımdır' });
    next();
  });
  api.use(express.json({ limit: '32kb' }));
  const cookie = req => /(?:^|;\s*)deste=([A-Za-z0-9_-]{43})/.exec(req.headers.cookie || '')?.[1];
  const signIn = async (res, userId) => { const t = randomBytes(32).toString('base64url'); await q('insert into sessions(token_hash, user_id) values($1,$2)', [sha(t), userId]); res.cookie('deste', t, { httpOnly: true, sameSite: 'lax', secure, maxAge: 180 * 864e5, path: '/' }); };
  const auth = async (req, res, next) => {
    const t = cookie(req), [u] = t ? await q(`select u.id, u.name from sessions s join users u on u.id = s.user_id where s.token_hash = $1 and u.deleted_at is null and s.created_at > now() - interval '180 days'`, [sha(t)]) : [];
    if (!u) bad('Əvvəlcə daxil ol', 401);
    req.me = u; if (req.method !== 'GET') limit('w' + u.id, 60, 60000); next();
  };
  const inGroup = async (g, u) => { const [m] = await q('select g.id, g.name, g.invite, m.role, m.muted from members m join groups g on g.id = m.group_id where m.group_id = $1 and m.user_id = $2', [id(g), u]); return m || bad('Qrup tapılmadı', 404); };

  // ---------- signing up and in
  api.get('/invite/:code', async (req, res) => {
    limit('i' + req.ip, 60, 6e5); const c = String(req.params.code).toUpperCase();
    if (startCode && same(c, startCode.toUpperCase())) return res.json({ start: true });
    const [g] = await q('select g.id, g.name, (select count(*)::int from members m where m.group_id = g.id) n from groups g where invite = $1', [c]);
    res.json(g ? { group: { name: g.name, n: g.n } } : bad('Bu dəvət işləmir. Yenisini istə.', 404));
  });
  async function join(t, u, c) {
    const [g] = await t('select id, name from groups where invite = $1 for update', [String(c).toUpperCase()]); if (!g) bad('Bu dəvət işləmir. Yenisini istə.', 404);
    const m = await t('select user_id from members where group_id = $1', [g.id]);
    if (!m.some(x => x.user_id === u)) { if (m.length >= MAX_MEMBERS) bad(`Qrup doludur. Ən çoxu ${MAX_MEMBERS} nəfər ola bilər.`); await t('insert into members(group_id, user_id) values($1,$2)', [g.id, u]); }
    return g.id;
  }
  api.post('/signup', async (req, res) => {
    limit('s' + req.ip, signupLimit, 36e5);
    const name = text(req.body?.name, 30, 'Adını yaz', 2), c = String(req.body?.code || '');
    if (req.body?.adult !== true) bad('Davam etmək üçün 18 yaşın tamam olmalıdır');
    const start = startCode && same(c.toUpperCase(), startCode.toUpperCase());
    const out = await tx(async t => { const [u] = await t('insert into users(name) values($1) returning id', [name]); return { u: u.id, g: start ? null : await join(t, u.id, c) }; });
    await signIn(res, out.u); if (out.g) await tellGroup(out.g); res.json({ groupId: out.g });
  });
  api.post('/login', async (req, res) => {
    limit('l' + req.ip, 10, 9e5); const c = String(req.body?.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const [u] = c.length === 12 ? await q('select id from users where code_hash = $1 and deleted_at is null', [sha(c)]) : []; if (!u) bad('Kod düzgün deyil');
    await signIn(res, u.id); res.json({ ok: true });
  });

  api.get('/admin/stats', async (req, res) => { limit('a' + req.ip, 20, 6e5); if (!adminKey || !same(req.get('x-admin-key') || '', adminKey)) bad('Açar düzgün deyil', 403); res.json(await stats(q)); });

  api.use(auth);
  api.post('/logout', async (req, res) => { await q('delete from sessions where token_hash = $1', [sha(cookie(req))]); res.clearCookie('deste', { path: '/' }).json({ ok: true }); });
  api.get('/me', async (req, res) => {
    await q(`insert into visits(user_id, day) values($1, (now() at time zone 'Asia/Baku')::date) on conflict do nothing`, [req.me.id]);
    const groups = await q(`select g.id, g.name, m.muted, (select count(*)::int from members x where x.group_id = g.id) n,
      (select count(*)::int from posts p where p.group_id = g.id and p.created_at > m.seen_at and p.user_id is distinct from $1) fresh
      from members m join groups g on g.id = m.group_id where m.user_id = $1 order by m.joined_at`, [req.me.id]);
    res.json({ me: req.me, groups, pushKey: push.key, activities: ACTIVITIES, areas: AREAS, fofAfter: FOF_AFTER_MIN, minPlayers: MIN_PLAYERS });
  });
  api.patch('/me', async (req, res) => { await q('update users set name = $2 where id = $1', [req.me.id, text(req.body?.name, 30, 'Adını yaz', 2)]); res.json({ ok: true }); });
  api.post('/code', async (req, res) => { const c = code(12); await q('update users set code_hash = $2 where id = $1', [req.me.id, sha(c)]); res.json({ code: c.match(/.{4}/g).join('-') }); });
  async function leave(t, g, u) {
    const [m] = await t('delete from members where group_id = $1 and user_id = $2 returning role', [g, u]); if (!m) return;
    const [next] = await t('select user_id from members where group_id = $1 order by joined_at limit 1', [g]);
    if (!next) await t('delete from groups where id = $1', [g]); else if (m.role === 'owner') await t(`update members set role = 'owner' where group_id = $1 and user_id = $2`, [g, next.user_id]);
  }
  api.delete('/me', async (req, res) => {
    const u = req.me.id, gs = (await q('select group_id from members where user_id = $1', [u])).map(r => r.group_id);
    const plans = await q(`select p.*, array(select user_id from plan_people x where x.plan_id = p.id and x.status in ('in','asked')) them from plans p where p.host_id = $1 and p.status = 'open' and p.starts_at > now()`, [u]);
    const joined = await q(`select p.* from plans p join plan_people x on x.plan_id = p.id where x.user_id = $1 and x.status in ('in','asked') and p.status = 'open' and p.starts_at > now()`, [u]);
    await tx(async t => {
      for (const g of gs) await leave(t, g, u);
      for (const s of ['delete from posts where user_id = $1', 'delete from comments where user_id = $1', 'delete from likes where user_id = $1', 'delete from answers where user_id = $1', 'delete from plan_people where user_id = $1',
        'delete from plans where host_id = $1', 'delete from games where author_id = $1', 'delete from push_subs where user_id = $1', 'delete from blocks where user_id = $1 or blocked_id = $1', 'delete from visits where user_id = $1', 'delete from sessions where user_id = $1',
        `update users set name = 'Silinmiş istifadəçi', code_hash = null, deleted_at = now() where id = $1`]) await t(s, [u]);
      await t(`delete from posts where (kind = 'result' and ref not in (select id from rounds)) or (kind = 'plan' and ref not in (select id from plans))`);
    });
    for (const p of plans) { alert(p.them, { title: `${p.title || p.activity} ləğv olundu`, body: 'Təşkilatçı hesabını sildi', url: '/#axsam' }); tell([...(await memberIds(p.group_id)), ...p.them], { p: 1 }); }
    for (const p of joined) { alert([p.host_id], { title: p.title || p.activity, body: `${req.me.name} gələ bilmir. Bir yer boşaldı.`, url: '/#axsam' }); await tellPlan(p); }
    for (const g of gs) await tellGroup(g); res.clearCookie('deste', { path: '/' }).json({ ok: true });
  });
  api.get('/stream', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' }).flushHeaders(); res.write('retry: 4000\n\n');
    const u = req.me.id, set = live.get(u) || live.set(u, new Set()).get(u); set.add(res);
    const beat = setInterval(() => res.write(':\n\n'), 25000); req.on('close', () => { clearInterval(beat); set.delete(res); if (!set.size) live.delete(u); });
  });

  // ---------- groups
  api.post('/groups', async (req, res) => {
    const name = text(req.body?.name, 40, 'Qrupun adını yaz', 2); const [{ n }] = await q('select count(*)::int n from members where user_id = $1', [req.me.id]); if (n >= 10) bad('Ən çoxu 10 qrupda ola bilərsən');
    const g = await tx(async t => { const [g] = await t('insert into groups(name, invite) values($1,$2) returning id', [name, code(10)]); await t(`insert into members(group_id, user_id, role) values($1,$2,'owner')`, [g.id, req.me.id]); return g; });
    res.json({ groupId: g.id });
  });
  api.post('/join', async (req, res) => { const g = await tx(t => join(t, req.me.id, req.body?.code || '')); await tellGroup(g); res.json({ groupId: g }); });
  api.post('/groups/:g/leave', async (req, res) => { const g = await inGroup(req.params.g, req.me.id); await tx(t => leave(t, g.id, req.me.id)); await tellGroup(g.id); res.json({ ok: true }); });
  api.post('/groups/:g/mute', async (req, res) => { const g = await inGroup(req.params.g, req.me.id); await q('update members set muted = $3 where group_id = $1 and user_id = $2', [g.id, req.me.id, req.body?.on === true]); res.json({ ok: true }); });
  api.post('/groups/:g/invite', async (req, res) => { const g = await inGroup(req.params.g, req.me.id); if (g.role !== 'owner') bad('Bunu yalnız qrupun sahibi edə bilər', 403); await q('update groups set invite = $2 where id = $1', [g.id, code(10)]); await tellGroup(g.id); res.json({ ok: true }); });
  api.delete('/groups/:g/members/:u', async (req, res) => { const g = await inGroup(req.params.g, req.me.id); if (g.role !== 'owner') bad('Bunu yalnız qrupun sahibi edə bilər', 403); if (req.params.u === req.me.id) bad('Özünü çıxarmaq üçün qrupdan ayrıl'); await tx(t => leave(t, g.id, id(req.params.u))); tell([req.params.u], { g: g.id }); await tellGroup(g.id); res.json({ ok: true }); });

  api.get('/groups/:g', async (req, res) => {
    const g = await inGroup(req.params.g, req.me.id), me = req.me.id;
    if ((await q(`select 1 from rounds where group_id = $1 and status = 'open' and ends_at <= now() limit 1`, [g.id])).length) await closeDue();
    await q('update members set seen_at = now() where group_id = $1 and user_id = $2', [g.id, me]);
    const members = await q('select u.id, u.name, m.role from members m join users u on u.id = m.user_id where m.group_id = $1 order by m.joined_at', [g.id]);
    const rounds = await q(`select r.id, r.ends_at, r.started_by, r.game_id, a.title, a.kind, jsonb_array_length(a.questions) n, array(select user_id from answers x where x.round_id = r.id order by x.created_at) played
      from rounds r join games a on a.id = r.game_id where r.group_id = $1 and r.status = 'open' order by r.ends_at`, [g.id]);
    const posts = await q(`select p.id, p.user_id, p.kind, p.body, p.ref, p.created_at, r.result, a.title, a.kind game,
      (select count(*)::int from likes l where l.post_id = p.id) likes, exists(select 1 from likes l where l.post_id = p.id and l.user_id = $2) liked
      from posts p left join rounds r on p.kind = 'result' and r.id = p.ref left join games a on a.id = r.game_id where p.group_id = $1 order by p.created_at desc limit 40`, [g.id, me]);
    const comments = posts.length ? await q('select id, post_id, user_id, body, created_at from comments where post_id = any($1::uuid[]) order by created_at', [posts.map(p => p.id)]) : [];
    const need = new Set([...posts.map(p => p.user_id), ...comments.map(c => c.user_id), ...rounds.flatMap(r => [r.started_by, ...r.played]), ...posts.flatMap(p => p.result ? (p.result.ranking?.map(x => x.u) || p.result.votes.flatMap(v => v.top)) : [])].filter(Boolean));
    const people = Object.fromEntries((await q('select id, name from users where id = any($1::uuid[])', [[...need]])).map(u => [u.id, u.name]));
    res.json({ group: { id: g.id, name: g.name, invite: g.invite, owner: g.role === 'owner', muted: g.muted }, members, rounds, people, posts: posts.map(p => ({ ...p, comments: comments.filter(c => c.post_id === p.id) })) });
  });
  api.post('/groups/:g/posts', async (req, res) => { const g = await inGroup(req.params.g, req.me.id); await q('insert into posts(group_id, user_id, body) values($1,$2,$3)', [g.id, req.me.id, text(req.body?.body, 1000, 'Bir şey yaz')]); await tellGroup(g.id); res.json({ ok: true }); });
  const post = async (p, u) => { const [r] = await q('select p.* from posts p join members m on m.group_id = p.group_id and m.user_id = $2 where p.id = $1', [id(p), u]); return r || bad('Paylaşım tapılmadı', 404); };
  api.delete('/posts/:p', async (req, res) => { const p = await post(req.params.p, req.me.id); if (p.user_id !== req.me.id) bad('Yalnız öz paylaşımını silə bilərsən', 403); await q('delete from posts where id = $1', [p.id]); await tellGroup(p.group_id); res.json({ ok: true }); });
  api.post('/posts/:p/comments', async (req, res) => {
    const p = await post(req.params.p, req.me.id), body = text(req.body?.body, 500, 'Cavab yaz'); await q('insert into comments(post_id, user_id, body) values($1,$2,$3)', [p.id, req.me.id, body]);
    if (p.user_id && p.user_id !== req.me.id && (await q('select 1 from members where group_id = $1 and user_id = $2 and not muted', [p.group_id, p.user_id])).length) alert([p.user_id], { title: `${req.me.name} cavab yazdı`, body: body.slice(0, 90), url: `/#qrup/${p.group_id}` });
    await tellGroup(p.group_id); res.json({ ok: true });
  });
  api.delete('/comments/:c', async (req, res) => { const [c] = await q('delete from comments where id = $1 and user_id = $2 returning post_id', [id(req.params.c), req.me.id]); if (!c) bad('Tapılmadı', 404); const [p] = await q('select group_id from posts where id = $1', [c.post_id]); await tellGroup(p.group_id); res.json({ ok: true }); });
  api.post('/posts/:p/like', async (req, res) => { const p = await post(req.params.p, req.me.id); await q(req.body?.on === true ? 'insert into likes(post_id, user_id) values($1,$2) on conflict do nothing' : 'delete from likes where post_id = $1 and user_id = $2', [p.id, req.me.id]); await tellGroup(p.group_id); res.json({ ok: true }); });

  // ---------- games
  api.get('/groups/:g/games', async (req, res) => { const g = await inGroup(req.params.g, req.me.id); res.json({ games: await q(`select a.id, a.title, a.kind, u.name author, jsonb_array_length(a.questions) n, exists(select 1 from rounds r where r.game_id = a.id and r.group_id = $1 and r.status = 'open') open,
    (select count(*)::int from rounds r where r.game_id = a.id and r.group_id = $1 and r.status = 'done') played from games a left join users u on u.id = a.author_id where a.group_id is null or a.group_id = $1 order by played, a.created_at desc`, [g.id]) }); });
  async function start(g, me, gameId) {
    const r = await tx(async t => {
      await t('select id from groups where id = $1 for update', [g.id]);
      const [a] = await t('select id, title from games where id = $1 and (group_id is null or group_id = $2)', [gameId, g.id]); if (!a) bad('Oyun tapılmadı', 404);
      const open = await t(`select game_id from rounds where group_id = $1 and status = 'open'`, [g.id]);
      if (open.some(o => o.game_id === a.id)) bad('Bu oyun artıq açıqdır'); if (open.length >= 3) bad('Üç oyun artıq açıqdır. Əvvəlcə onları bitirin.');
      const [r] = await t(`insert into rounds(game_id, group_id, started_by, ends_at) values($1,$2,$3, now() + make_interval(hours => $4)) returning id`, [a.id, g.id, me.id, ROUND_HOURS]); return { ...r, title: a.title };
    });
    await schedule(); await alertGroup(g.id, [me.id], { title: g.name, body: `${me.name} oyun başlatdı: ${r.title}`, url: `/#oyun/${r.id}` }); await tellGroup(g.id); return r.id;
  }
  api.post('/groups/:g/rounds', async (req, res) => { const g = await inGroup(req.params.g, req.me.id); res.json({ roundId: await start(g, req.me, id(req.body?.gameId)) }); });
  api.post('/groups/:g/games', async (req, res) => {
    const g = await inGroup(req.params.g, req.me.id), b = req.body || {}, title = text(b.title, 50, 'Oyuna ad ver', 2), kind = b.kind === 'quiz' ? 'quiz' : 'vote';
    if (!Array.isArray(b.questions) || !b.questions.length || b.questions.length > 10) bad('1–10 sual əlavə et');
    const qs = b.questions.map((k, i) => { const t = text(k?.t, 160, `${i + 1}-ci sualı yaz`); if (kind === 'vote') return { t }; if (!Array.isArray(k.a) || k.a.length < 2 || k.a.length > 4) bad('Hər sualda 2–4 cavab olmalıdır'); const a = k.a.map(x => text(x, 80, `${i + 1}-ci sualın bütün cavablarını yaz`)); if (!Number.isInteger(k.ok) || k.ok < 0 || k.ok >= a.length) bad(`${i + 1}-ci sualın düzgün cavabını seç`); return { t, a, ok: k.ok }; });
    const [a] = await q('insert into games(group_id, author_id, title, kind, questions) values($1,$2,$3,$4,$5) returning id', [g.id, req.me.id, title, kind, JSON.stringify(qs)]);
    res.json({ gameId: a.id, roundId: await start(g, req.me, a.id).catch(e => { if (e.status === 400) return null; throw e; }) });
  });
  const round = async (r, u) => { const [x] = await q('select r.*, a.title, a.kind, a.questions, b.answers mine from rounds r join games a on a.id = r.game_id join members m on m.group_id = r.group_id and m.user_id = $2 left join answers b on b.round_id = r.id and b.user_id = $2 where r.id = $1', [id(r), u]); return x || bad('Oyun tapılmadı', 404); };
  const show = async r => ({ id: r.id, groupId: r.group_id, title: r.title, kind: r.kind, status: r.status, ends_at: r.ends_at, mine: r.mine, questions: r.questions.map(k => ({ t: k.t, ...(k.a ? { a: k.a } : {}), ...(k.a && r.mine ? { ok: k.ok } : {}) })), members: r.kind === 'vote' ? await q('select u.id, u.name from members m join users u on u.id = m.user_id where m.group_id = $1 order by u.name', [r.group_id]) : undefined, played: (await q('select count(*)::int n from answers where round_id = $1', [r.id]))[0].n });
  api.get('/rounds/:r', async (req, res) => res.json(await show(await round(req.params.r, req.me.id))));
  api.post('/rounds/:r/answers', async (req, res) => {
    const r = await round(req.params.r, req.me.id), a = req.body?.answers; if (r.mine) bad('Artıq oynamısan');
    if (!Array.isArray(a) || a.length !== r.questions.length) bad('Bütün suallara cavab ver');
    if (r.kind === 'quiz') a.forEach((v, i) => { if (!Number.isInteger(v) || v < 0 || v >= r.questions[i].a.length) bad('Cavab düzgün deyil'); });
    else { const m = await memberIds(r.group_id); a.forEach(v => { if (!m.includes(v)) bad('Bu adam qrupda deyil'); }); }
    await tx(async t => { const [o] = await t(`select id from rounds where id = $1 and status = 'open' and ends_at > now() for update`, [r.id]); if (!o) bad('Bu oyun artıq bağlanıb'); if (!(await t('insert into answers(round_id, user_id, answers) values($1,$2,$3) on conflict do nothing returning round_id', [r.id, req.me.id, JSON.stringify(a)])).length) bad('Artıq oynamısan'); });
    const [c] = await q('select (select count(*)::int from answers where round_id = $1) a, (select count(*)::int from members where group_id = $2) m', [r.id, r.group_id]);
    if (c.a >= c.m && c.a >= MIN_PLAYERS) { await closeRound(r.id); await schedule(); } else await tellGroup(r.group_id);
    res.json(await show(await round(r.id, req.me.id)));
  });

  // ---------- tonight
  // A person sees a plan if they are in its group, already have a place, or (after a while) share a group with someone in it.
  const SEE = `(exists(select 1 from members m where m.group_id = p.group_id and m.user_id = $1) or exists(select 1 from plan_people x where x.plan_id = p.id and x.user_id = $1 and x.status in ('in','asked'))
    or (p.scope = 'fof' and p.created_at <= now() - interval '${FOF_AFTER_MIN} minutes' and exists(select 1 from members a join members b on b.group_id = a.group_id join members c on c.user_id = b.user_id where a.user_id = $1 and c.group_id = p.group_id)))
    and not exists(select 1 from blocks k where (k.user_id = $1 and k.blocked_id = p.host_id) or (k.user_id = p.host_id and k.blocked_id = $1))`;
  const seePlan = async (p, u) => { const [r] = await q(`select p.*, exists(select 1 from members m where m.group_id = p.group_id and m.user_id = $1) inside from plans p where p.id = $2 and p.status = 'open' and ${SEE}`, [u, id(p)]); return r || bad('Plan tapılmadı', 404); };
  const VIA = `(select u.name from members a join members b on b.group_id = a.group_id join members c on c.user_id = b.user_id join users u on u.id = b.user_id where a.user_id = $1 and c.group_id = p.group_id and b.user_id <> $1 order by (b.user_id = p.host_id), u.name limit 1)`;
  api.get('/plans', async (req, res) => {
    const me = req.me.id, ps = await q(`select p.*, h.name host, g.name gname, exists(select 1 from members m where m.group_id = p.group_id and m.user_id = $1) inside, ${VIA} via from plans p join users h on h.id = p.host_id join groups g on g.id = p.group_id
      where p.status = 'open' and p.starts_at > now() - interval '14 hours' and ${SEE} order by p.starts_at limit 80`, [me]);
    const pp = ps.length ? await q(`select x.plan_id, x.user_id id, x.status, x.outside, x.came, u.name, (select count(*)::int from plan_people y where y.user_id = u.id and y.came is not null) been, (select count(*)::int from plan_people y where y.user_id = u.id and y.came) came_n
      from plan_people x join users u on u.id = x.user_id where x.plan_id = any($1::uuid[]) and x.status in ('in','asked') order by x.at`, [ps.map(p => p.id)]) : [];
    const vias = {}; for (const p of ps.filter(p => p.host_id === me)) for (const a of pp.filter(x => x.plan_id === p.id && x.outside)) vias[a.id] = (await q(`select u.name from members a join members b on b.group_id = a.group_id join members c on c.user_id = b.user_id join users u on u.id = b.user_id where a.user_id = $1 and c.group_id = $2 and b.user_id <> $1 limit 1`, [a.id, p.group_id]))[0]?.name;
    res.json({ plans: ps.map(p => {
      const all = pp.filter(x => x.plan_id === p.id), going = all.filter(x => x.status === 'in'), mine = all.find(x => x.id === me)?.status || null, host = p.host_id === me, close = host || p.inside || mine === 'in';
      return { id: p.id, activity: p.activity, title: p.title, starts_at: p.starts_at, area: p.area, note: p.note, need: p.need, taken: going.length, scope: host ? p.scope : undefined, created_at: p.created_at, host: { id: p.host_id, name: p.host }, mine, isHost: host, inside: p.inside, group: p.inside ? p.gname : undefined, groupId: p.inside ? p.group_id : undefined, via: p.inside ? undefined : p.via,
        place: host || mine === 'in' ? p.place : undefined, going: close ? going.map(x => ({ id: x.id, name: x.name, ...(host ? { came: x.came } : {}) })) : undefined,
        asked: host ? all.filter(x => x.status === 'asked').map(x => ({ id: x.id, name: x.name, via: vias[x.id], been: x.been, came: x.came_n })) : undefined };
    }) });
  });
  const fields = b => {
    const activity = ACTIVITIES.includes(b.activity) ? b.activity : bad('Məşğuliyyət seç'), at = new Date(b.starts_at); if (isNaN(at)) bad('Vaxt seç');
    if (at < Date.now() + 5 * 60000) bad('Bu vaxt artıq keçir. Bir az sonranı seç.'); if (at > Date.now() + 48 * 36e5) bad('Ən çoxu iki gün qabağa plan qurmaq olar');
    if (!Number.isInteger(b.need) || b.need < 1 || b.need > 15) bad('1–15 nəfər seç');
    return { activity, title: activity === 'Başqa' ? text(b.title, 40, 'Nə edəcəyinizi yaz') : '', at, area: AREAS.includes(b.area) ? b.area : bad('Rayon seç'), place: text(b.place ?? '', 100, '', 0), note: text(b.note ?? '', 160, '', 0), need: b.need, scope: b.scope === 'group' ? 'group' : 'fof' };
  };
  const label = p => p.title || p.activity;
  api.post('/plans', async (req, res) => {
    const g = await inGroup(req.body?.groupId, req.me.id), f = fields(req.body); const [{ n }] = await q(`select count(*)::int n from plans where host_id = $1 and status = 'open' and starts_at > now()`, [req.me.id]); if (n >= 5) bad('Artıq 5 açıq planın var');
    const p = await tx(async t => { const [p] = await t('insert into plans(group_id, host_id, activity, title, starts_at, area, place, note, need, scope) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *', [g.id, req.me.id, f.activity, f.title, f.at.toISOString(), f.area, f.place, f.note, f.need, f.scope]);
      await t(`insert into posts(group_id, user_id, kind, body, ref) values($1,$2,'plan',$3,$4)`, [g.id, req.me.id, `${label(f)}, saat ${clock(f.at)}, ${f.area}. ${f.need} nəfər lazımdır.`, p.id]); return p; });
    await alertGroup(g.id, [req.me.id], { title: `${label(f)}, ${clock(f.at)}`, body: `${req.me.name}: ${f.need} nəfər lazımdır, ${f.area}`, url: '/#axsam' }); await tellGroup(g.id); await tellPlan(p); res.json({ planId: p.id });
  });
  const mine = async (p, u) => { const [r] = await q(`select * from plans where id = $1 and host_id = $2 and status = 'open'`, [id(p), u]); return r || bad('Plan tapılmadı', 404); };
  const inIds = async p => (await q(`select user_id from plan_people where plan_id = $1 and status in ('in','asked')`, [p])).map(r => r.user_id);
  api.patch('/plans/:p', async (req, res) => {
    const p = await mine(req.params.p, req.me.id), f = fields({ ...req.body, activity: p.activity, title: p.title || 'x' });
    await tx(async t => { await t('select id from plans where id = $1 for update', [p.id]); const [{ n }] = await t(`select count(*)::int n from plan_people where plan_id = $1 and status = 'in'`, [p.id]); if (f.need < n) bad(`Artıq ${n} nəfər qoşulub`); await t('update plans set starts_at = $2, area = $3, place = $4, note = $5, need = $6, scope = $7 where id = $1', [p.id, f.at.toISOString(), f.area, f.place, f.note, f.need, f.scope]); });
    if (+new Date(p.starts_at) !== +f.at || p.place !== f.place || p.area !== f.area) alert(await inIds(p.id), { title: `${label(p)} dəyişdi`, body: `Saat ${clock(f.at)}, ${f.area}`, url: '/#axsam' });
    await tellPlan(p); res.json({ ok: true });
  });
  api.delete('/plans/:p', async (req, res) => { const p = await mine(req.params.p, req.me.id); await q(`update plans set status = 'cancelled' where id = $1`, [p.id]); await q(`delete from posts where kind = 'plan' and ref = $1`, [p.id]); alert(await inIds(p.id), { title: `${label(p)} ləğv olundu`, body: `${req.me.name} planı ləğv etdi`, url: '/#axsam' }); await tellGroup(p.group_id); await tellPlan(p); res.json({ ok: true }); });
  const seat = async (t, p) => { const [r] = await t(`select need, starts_at > now() soon, (select count(*)::int from plan_people where plan_id = $1 and status = 'in') n from plans where id = $1 and status = 'open' for update`, [p]); if (!r) bad('Plan tapılmadı', 404); if (!r.soon) bad('Bu plan artıq başlayıb'); if (r.n >= r.need) bad('Yer qalmadı'); return r; };
  api.post('/plans/:p/join', async (req, res) => {
    const p = await seePlan(req.params.p, req.me.id); if (p.host_id === req.me.id) bad('Bu sənin planındır');
    const st = p.inside ? 'in' : 'asked';
    await tx(async t => { await t('select id from plans where id = $1 for update', [p.id]); await seat(t, p.id); const [old] = await t('select status from plan_people where plan_id = $1 and user_id = $2', [p.id, req.me.id]); if (old?.status === 'declined') bad('Təşkilatçı bu dəfə qəbul etmədi'); if (old && old.status !== 'left') return; await t(`insert into plan_people(plan_id, user_id, status, outside) values($1,$2,$3,$4) on conflict(plan_id, user_id) do update set status = $3, outside = $4, at = now()`, [p.id, req.me.id, st, !p.inside]); });
    alert([p.host_id], { title: label(p), body: st === 'in' ? `${req.me.name} qoşuldu` : `${req.me.name} qoşulmaq istəyir`, url: '/#axsam' }); await tellPlan(p); res.json({ status: st });
  });
  api.post('/plans/:p/leave', async (req, res) => {
    const [r] = await q(`update plan_people x set status = 'left' from plans p, plan_people o where p.id = x.plan_id and o.plan_id = x.plan_id and o.user_id = x.user_id and x.plan_id = $1 and x.user_id = $2 and x.status in ('in','asked') and p.starts_at > now() returning p.*, o.status was`, [id(req.params.p), req.me.id]); if (!r) bad('Plan tapılmadı', 404);
    const p = { ...r, id: req.params.p }; if (r.was === 'in') alert([p.host_id], { title: label(p), body: `${req.me.name} gələ bilmir. Bir yer boşaldı.`, url: '/#axsam' }); await tellPlan(p); res.json({ ok: true });
  });
  api.post('/plans/:p/decide', async (req, res) => {
    const p = await mine(req.params.p, req.me.id), u = id(req.body?.userId), yes = req.body?.accept === true;
    await tx(async t => { if (yes) await seat(t, p.id); if (!(await t(`update plan_people set status = $3, at = now() where plan_id = $1 and user_id = $2 and status = 'asked' returning user_id`, [p.id, u, yes ? 'in' : 'declined'])).length) bad('Müraciət tapılmadı', 404); });
    if (yes) alert([u], { title: label(p), body: `${req.me.name} səni qəbul etdi. Yerə bax.`, url: '/#axsam' }); await tellPlan(p); tell([u], { p: 1 }); res.json({ ok: true });
  });
  api.post('/plans/:p/came', async (req, res) => { const p = await mine(req.params.p, req.me.id); if (new Date(p.starts_at) > new Date()) bad('Plan hələ başlamayıb'); if (typeof req.body?.came !== 'boolean') bad('Cavab seç'); await q(`update plan_people set came = $3 where plan_id = $1 and user_id = $2 and status = 'in'`, [p.id, id(req.body?.userId), req.body.came]); await tellPlan(p); res.json({ ok: true }); });

  // ---------- safety and alerts
  const near = async (me, u) => { const r = await q(`select 1 from members a join members b on b.group_id = a.group_id where a.user_id = $1 and b.user_id = $2 union all select 1 from plans p where p.host_id = $2 and ${SEE} union all select 1 from plan_people x join plans p on p.id = x.plan_id where p.host_id = $1 and x.user_id = $2 limit 1`, [me, id(u)]); if (!r.length || me === u) bad('Tapılmadı', 404); };
  api.post('/report', async (req, res) => { limit('r' + req.me.id, 10, 36e5); await near(req.me.id, req.body?.userId); await q('insert into reports(by_id, about_id, what, reason) values($1,$2,$3,$4)', [req.me.id, req.body.userId, text(req.body?.what ?? '', 300, '', 0), text(req.body?.reason, 500, 'Nə baş verdiyini yaz')]); res.json({ ok: true }); });
  api.post('/block', async (req, res) => { const u = req.body?.userId; await near(req.me.id, u); await tx(async t => { await t('insert into blocks(user_id, blocked_id) values($1,$2) on conflict do nothing', [req.me.id, u]); await t(`update plan_people x set status = 'left' from plans p where p.id = x.plan_id and p.starts_at > now() and x.status in ('in','asked') and ((p.host_id = $1 and x.user_id = $2) or (p.host_id = $2 and x.user_id = $1))`, [req.me.id, u]); }); tell([req.me.id, u], { p: 1 }); res.json({ ok: true }); });
  api.get('/blocks', async (req, res) => res.json({ blocks: await q('select u.id, u.name from blocks b join users u on u.id = b.blocked_id where b.user_id = $1', [req.me.id]) }));
  api.delete('/block/:u', async (req, res) => { await q('delete from blocks where user_id = $1 and blocked_id = $2', [req.me.id, id(req.params.u)]); res.json({ ok: true }); });
  api.post('/push', async (req, res) => {
    const s = req.body || {}; let host = ''; try { const x = new URL(s.endpoint); if (x.protocol === 'https:') host = x.hostname; } catch {}
    // Only the browsers' own alert services, so the server cannot be pointed at other addresses.
    if (!/(^|\.)(googleapis\.com|push\.apple\.com|mozilla\.com|notify\.windows\.com)$/.test(host) || typeof s.keys?.p256dh !== 'string' || typeof s.keys?.auth !== 'string') bad('Bildiriş qoşulmadı');
    await q('insert into push_subs(endpoint, user_id, keys) values($1,$2,$3) on conflict(endpoint) do update set user_id = $2, keys = $3', [s.endpoint, req.me.id, JSON.stringify({ p256dh: s.keys.p256dh, auth: s.keys.auth })]); res.json({ ok: true });
  });
  api.delete('/push', async (req, res) => { await q('delete from push_subs where endpoint = $1 and user_id = $2', [String(req.body?.endpoint || ''), req.me.id]); res.json({ ok: true }); });

  api.use((req, res) => res.status(404).json({ error: 'Tapılmadı' }));
  app.use((req, res) => res.redirect('/'));
  app.use((e, req, res, next) => { if (res.headersSent) return next(e); const s = e.status || 500; if (s >= 500) console.error(req.method, req.path, e); res.status(s).json({ error: s >= 500 ? 'Nəsə alınmadı. Yenidən cəhd et.' : e instanceof Oops ? e.message : 'Sorğu düzgün deyil' }); });
  await closeDue();
  app.locals.closeDue = closeDue; app.locals.stop = () => { clearTimeout(timer); for (const s of live.values()) for (const r of s) r.end(); };
  return app;
}
