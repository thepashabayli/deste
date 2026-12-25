import * as webpush from 'web-push';
// Alert keys are made once and kept in the database, so nobody has to configure them.
export async function openPush(db, contact) {
  await db.q(`insert into settings(key, value) values('vapid', $1) on conflict do nothing`, [JSON.stringify(webpush.generateVAPIDKeys())]);
  const [{ value }] = await db.q(`select value from settings where key = 'vapid'`);
  return {
    key: value.publicKey,
    async send(userIds, msg) {
      if (!userIds.length) return;
      const subs = await db.q('select endpoint, keys from push_subs where user_id = any($1::uuid[])', [userIds]);
      await Promise.all(subs.map(s => webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, JSON.stringify(msg), { TTL: 6 * 3600, timeout: 8000, vapidDetails: { subject: contact, publicKey: value.publicKey, privateKey: value.privateKey } })
        .catch(e => { if (e.statusCode === 404 || e.statusCode === 410) return db.q('delete from push_subs where endpoint = $1', [s.endpoint]); console.error('push', e.statusCode || e.message); })));
    }
  };
}
