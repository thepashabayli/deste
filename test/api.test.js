import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.js';
import { createApp } from '../app.js';
let db, app, srv, base; const sent = [];
before(async () => { db = await openDb({ url: process.env.TEST_DATABASE_URL || '', dir: 'memory' }); app = await createApp(db, { signupLimit: 500, startCode: 'BASLA', adminKey: 'k'.repeat(20), push: { key: 'x', send: async (u, m) => { sent.push([u, m]); } } }); srv = app.listen(0); await new Promise(r => srv.once('listening', r)); base = `http://127.0.0.1:${srv.address().port}/api`; });
after(async () => { app.locals.stop(); srv.close(); srv.closeAllConnections(); await db.close(); });
class Me {
  async call(method, p, body, want = 200) { const r = await fetch(base + p, { method, headers: { ...(method !== 'GET' ? { 'content-type': 'application/json' } : {}), cookie: this.c || '' }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) }); const s = r.headers.get('set-cookie'); if (s) this.c = s.split(';')[0]; const j = await r.json(); assert.equal(r.status, want, `${method} ${p}: ${r.status} ${JSON.stringify(j)}`); return j; }
  get(p, w) { return this.call('GET', p, 0, w); } post(p, b, w) { return this.call('POST', p, b, w); } del(p, b, w) { return this.call('DELETE', p, b, w); }
}
const join = async (name, code) => { const m = new Me(); m.name = name; m.g = (await m.post('/signup', { name, code, adult: true })).groupId; m.id = (await m.get('/me')).me.id; return m; };
const crew = async (n, label = 'Qrup') => { const a = await join(label + ' 0', 'BASLA'); a.g = (await a.post('/groups', { name: label + ' qrupu' })).groupId; const code = (await a.get('/groups/' + a.g)).group.invite, all = [a]; for (let i = 1; i < n; i++) all.push(await join(`${label} ${i}`, code)); return { all, g: a.g, code }; };
const soon = (h = 3) => new Date(Date.now() + h * 36e5).toISOString();
const plan = (g, o) => ({ groupId: g, activity: 'Futbol', starts_at: soon(), area: 'Yasamal', place: 'Gizli meydança', need: 1, scope: 'fof', ...o });

test('sign-up needs a valid code, a name and 18+', async () => {
  const m = new Me(); await m.post('/signup', { name: 'Ali', code: 'YALAN', adult: true }, 404); await m.post('/signup', { name: 'Ali', code: 'BASLA' }, 400); await m.post('/signup', { name: '', code: 'BASLA', adult: true }, 400); await m.get('/me', 401);
  assert.equal((await db.q(`select count(*)::int n from users where name = 'Ali'`))[0].n, 0, 'a failed sign-up leaves no account');
});
test('outsiders cannot read or change a group', async () => {
  const A = await crew(2, 'A'), B = await crew(1, 'B'), x = B.all[0];
  await A.all[0].post(`/groups/${A.g}/posts`, { body: '<img src=x onerror=alert(1)>' }); const p = (await A.all[0].get('/groups/' + A.g)).posts[0];
  await x.get('/groups/' + A.g, 404); await x.post(`/groups/${A.g}/posts`, { body: 'x' }, 404); await x.post(`/posts/${p.id}/comments`, { body: 'x' }, 404); await x.post(`/posts/${p.id}/like`, { on: true }, 404); await x.del('/posts/' + p.id, {}, 404);
  await A.all[1].del('/posts/' + p.id, {}, 403); await A.all[1].del(`/groups/${A.g}/members/${A.all[0].id}`, {}, 403); await A.all[1].post(`/groups/${A.g}/invite`, {}, 403); await x.get('/groups/zzz', 404);
});
test('requests that are not JSON are refused', async () => { const r = await fetch(base + '/logout', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' }); assert.equal(r.status, 415); });
test('removed members lose access, old invites stop working, ownership passes on', async () => {
  const A = await crew(3, 'C'), [o, m, k] = A.all; await o.del(`/groups/${A.g}/members/${m.id}`); await m.get('/groups/' + A.g, 404);
  await o.post(`/groups/${A.g}/invite`); await m.post('/join', { code: A.code }, 404); await o.post(`/groups/${A.g}/leave`); assert.equal((await k.get('/groups/' + A.g)).group.owner, true);
});
test('a login code moves an account to another device and only the newest works', async () => {
  const a = await join('Kod', 'BASLA'), c1 = (await a.post('/code')).code, c2 = (await a.post('/code')).code, b = new Me(); await b.post('/login', { code: c1 }, 400); await b.post('/login', { code: c2.toLowerCase() }); assert.equal((await b.get('/me')).me.id, a.id); await b.post('/logout'); await b.get('/me', 401); await a.get('/me');
});
test('quiz: answers stay hidden until you play; result after everyone has played', async () => {
  const { all: [a, b, c], g } = await crew(3, 'Q'), r = await a.post(`/groups/${g}/games`, { title: 'Bizim viktorina', kind: 'quiz', questions: [{ t: 'Harada tanış olduq?', a: ['Məktəb', 'Kurs', 'İş'], ok: 1 }] });
  const before = await b.get('/rounds/' + r.roundId); assert.ok(!JSON.stringify(before).includes('"ok"'), 'right answer leaked');
  await b.post(`/rounds/${r.roundId}/answers`, { answers: [9] }, 400); await b.post(`/rounds/${r.roundId}/answers`, { answers: [1] }); await b.post(`/rounds/${r.roundId}/answers`, { answers: [1] }, 400); await a.post(`/rounds/${r.roundId}/answers`, { answers: [0] });
  assert.equal((await a.get('/groups/' + g)).rounds.length, 1); await c.post(`/rounds/${r.roundId}/answers`, { answers: [1] });
  const f = await a.get('/groups/' + g), res = f.posts.find(p => p.kind === 'result').result; assert.equal(f.rounds.length, 0); assert.deepEqual(res.ranking.map(x => x.s), [1, 1, 0]);
});
test('vote games only accept group members; games close on time and fail with one player', async () => {
  const { all: [a, b], g } = await crew(3, 'V'), x = await join('Kənar', 'BASLA'), games = (await a.get(`/groups/${g}/games`)).games.filter(k => k.kind === 'vote');
  const r1 = (await a.post(`/groups/${g}/rounds`, { gameId: games[0].id })).roundId, r2 = (await a.post(`/groups/${g}/rounds`, { gameId: games[1].id })).roundId; await a.post(`/groups/${g}/rounds`, { gameId: games[0].id }, 400); await x.get('/rounds/' + r1, 404);
  await a.post(`/rounds/${r1}/answers`, { answers: [x.id, b.id, b.id] }, 400); await a.post(`/rounds/${r1}/answers`, { answers: [b.id, b.id, a.id] }); await b.post(`/rounds/${r1}/answers`, { answers: [b.id, a.id, a.id] }); await a.post(`/rounds/${r2}/answers`, { answers: [a.id, a.id, a.id] });
  await db.q(`update rounds set ends_at = now() - interval '1 minute' where group_id = $1`, [g]); await b.post(`/rounds/${r2}/answers`, { answers: [a.id, a.id, a.id] }, 400);
  const f = await a.get('/groups/' + g); assert.equal(f.rounds.length, 0); const rs = f.posts.filter(p => p.kind === 'result'); assert.equal(rs.length, 1); assert.deepEqual(rs[0].result.votes[0].top, [b.id]); assert.equal(rs[0].result.votes[0].m, 2);
  assert.equal((await db.q('select status from rounds where id = $1', [r2]))[0].status, 'failed');
});
test('tonight: group first, friends of friends later, strangers never; place only for people who are in', async () => {
  const A = await crew(3, 'P'), [host, mutual, mate] = A.all, B = await crew(1, 'R'), fof = B.all[0]; await mutual.post('/join', { code: B.code }); const far = (await crew(1, 'S')).all[0];
  const { planId: id } = await host.post('/plans', plan(A.g)); const find = async m => (await m.get('/plans')).plans.find(p => p.id === id);
  assert.ok(await find(mate)); assert.equal((await find(mate)).place, undefined); assert.equal(await find(fof), undefined); await fof.post(`/plans/${id}/join`, {}, 404);
  await db.q(`update plans set created_at = now() - interval '31 minutes' where id = $1`, [id]);
  const seen = await find(fof); assert.ok(seen); assert.equal(seen.via, 'P 1'); assert.equal(seen.going, undefined); assert.equal(seen.place, undefined); assert.equal(seen.group, undefined); assert.equal(await find(far), undefined); await far.post(`/plans/${id}/join`, {}, 404);
  assert.equal((await fof.post(`/plans/${id}/join`)).status, 'asked'); assert.equal((await find(fof)).place, undefined); await fof.post(`/plans/${id}/decide`, { userId: fof.id, accept: true }, 404);
  assert.equal((await find(host)).asked[0].via, 'P 1'); await host.post(`/plans/${id}/decide`, { userId: fof.id, accept: true }); assert.equal((await find(fof)).place, 'Gizli meydança'); await mate.post(`/plans/${id}/join`, {}, 400);
  await fof.post(`/plans/${id}/leave`); assert.equal((await find(fof)).place, undefined); assert.equal((await mate.post(`/plans/${id}/join`)).status, 'in');
  await host.post(`/plans/${id}/came`, { userId: mate.id, came: true }, 400); await db.q(`update plans set starts_at = now() - interval '1 hour' where id = $1`, [id]); await host.post(`/plans/${id}/came`, { userId: mate.id, came: true });
});
test('two people cannot take the last place', async () => { const { all: [h, a, b, c], g } = await crew(4, 'Y'), { planId } = await h.post('/plans', plan(g, { scope: 'group' })); const rs = await Promise.all([a, b, c].map(m => fetch(`${base}/plans/${planId}/join`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: m.c }, body: '{}' }).then(r => r.status))); assert.deepEqual(rs.sort(), [200, 400, 400]); });
test('group-only plans never reach friends of friends; declined people cannot ask again; blocks hide both ways', async () => {
  const A = await crew(2, 'D'), [h, m] = A.all, B = await crew(1, 'E'), f = B.all[0]; await m.post('/join', { code: B.code }); const old = p => db.q(`update plans set created_at = now() - interval '2 hours' where id = $1`, [p]);
  const p1 = (await h.post('/plans', plan(A.g, { scope: 'group' }))).planId, p2 = (await h.post('/plans', plan(A.g, { activity: 'Okey' }))).planId; await old(p1); await old(p2); const ids = async () => (await f.get('/plans')).plans.map(p => p.id); assert.deepEqual(await ids(), [p2]);
  await f.post(`/plans/${p2}/join`); await h.post(`/plans/${p2}/decide`, { userId: f.id, accept: false }); await f.post(`/plans/${p2}/join`, {}, 400); await h.post('/report', { userId: f.id, reason: 'Sınaq' }); await h.post('/block', { userId: f.id }); assert.deepEqual(await ids(), []);
});
test('bad plans are refused', async () => { const { all: [h], g } = await crew(1, 'Z'); for (const o of [{ starts_at: soon(-1) }, { starts_at: soon(80) }, { need: 0 }, { need: 1.5 }, { area: 'Mars' }, { activity: 'Başqa', title: '' }]) await h.post('/plans', plan(g, o), 400); await h.post('/plans', plan('00000000-0000-0000-0000-000000000000'), 404); });
test('deleting an account removes what the person wrote', async () => {
  const { all: [h, m], g } = await crew(2, 'X'); await h.post(`/groups/${g}/posts`, { body: 'gizli söz' }); const { planId } = await h.post('/plans', plan(g)); await m.post(`/plans/${planId}/join`); sent.length = 0; await h.del('/me'); assert.ok(sent.some(([u, x]) => u.includes(m.id) && x.title.includes('ləğv')), 'people who joined are told'); await h.get('/me', 401); const f = await m.get('/groups/' + g); assert.equal(f.posts.length, 0); assert.equal(f.members.length, 1); assert.equal(f.group.owner, true); assert.equal((await m.get('/plans')).plans.length, 0);
});
test('alerts cannot be pointed at other servers; results page needs its key', async () => {
  const a = await join('Push', 'BASLA'), keys = { p256dh: 'x', auth: 'y' }; for (const e of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://evilgoogleapis.com/x', 'nope']) await a.post('/push', { endpoint: e, keys }, 400); await a.post('/push', { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys });
  await a.get('/admin/stats', 403); const r = await fetch(base + '/admin/stats', { headers: { 'x-admin-key': 'k'.repeat(20) } }), s = await r.json(); assert.equal(r.status, 200); assert.ok(s.people > 5 && s.rounds.n >= 3 && s.rounds.k === 2);
});
