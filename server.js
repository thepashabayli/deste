import { openDb } from './db.js';
import { openPush } from './push.js';
import { createApp } from './app.js';
import { SCHEMA } from './db.js';
const { PORT = 3000, START_CODE, ADMIN_KEY, CONTACT = 'mailto:admin@example.com', NODE_ENV } = process.env, prod = NODE_ENV === 'production';
if (prod && (!START_CODE || !ADMIN_KEY || ADMIN_KEY.length < 16)) { console.error('Set START_CODE and an ADMIN_KEY of at least 16 characters.'); process.exit(1); }
const db = await openDb(); await db.exec(SCHEMA);
const push = await openPush(db, CONTACT);
const app = await createApp(db, { push, startCode: START_CODE || 'BASLA', adminKey: ADMIN_KEY || 'local-admin-key', secure: prod });
const server = app.listen(PORT, () => console.log(`Dəstə: http://localhost:${PORT}${prod ? '' : '  (start code BASLA, results page key local-admin-key)'}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { app.locals.stop(); server.close(async () => { await db.close(); process.exit(0); }); setTimeout(() => process.exit(0), 5000).unref(); });
