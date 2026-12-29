// Make admin portal keys. Run: npx tsx tests/site-config.test.ts
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

process.env.DISABLE_FIRESTORE = '1';
process.env.R2_ENDPOINT = 'https://s3.example.test';
process.env.R2_REGION = 'us-east-005';
process.env.R2_BUCKET = 'b';
delete process.env.R2_ACCESS_KEY_ID; delete process.env.R2_SECRET_ACCESS_KEY; delete process.env.VIRUSTOTAL_API_KEY;
process.env.FIREBASE_API_KEY = 'env-firebase-key';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const sc = await import('../server/siteConfig.js');
const { blobStore } = await import('../server/storage.js');
const push = await import('../server/push.js');
const vt = await import('../server/virustotal.js');

let doc: Record<string, unknown> | null = {};
sc.__test.setLoader(async () => doc);
const ts = { updatedAt: '2026-12-29T00:00:00Z' };

// 1. nothing in the portal -> env or missing
await sc.reload();
assert.equal(sc.keySource('FIREBASE_API_KEY'), 'env');
assert.equal(sc.keySource('VIRUSTOTAL_API_KEY'), 'missing');
assert.equal(blobStore.kind, 'firestore'); assert.equal(vt.virusScanEnabled(), false);
console.log('ok  env fallback and missing');

// 2. portal wins; "_" fields and bad shapes are ignored
doc = { VIRUSTOTAL_API_KEY: { value: 'vt-portal', ...ts }, FIREBASE_API_KEY: { value: 'fb-portal', ...ts }, _meta: { value: 'ignore-me' }, R2_ACCESS_KEY_ID: 'not-an-object', R2_SECRET_ACCESS_KEY: { value: '   ' } };
await sc.reload();
assert.equal(sc.getKey('FIREBASE_API_KEY'), 'fb-portal'); assert.equal(sc.keySource('FIREBASE_API_KEY'), 'portal');
assert.equal(sc.getKey('_meta'), undefined); assert.equal(sc.keySource('R2_ACCESS_KEY_ID'), 'missing');
assert.equal(vt.virusScanEnabled(), true);
console.log('ok  portal wins, _ and malformed ignored');

// 3. clients rebuild when keys change
doc = { ...doc, R2_ACCESS_KEY_ID: { value: 'id1' }, R2_SECRET_ACCESS_KEY: { value: 'sec1' } };
await sc.reload();
assert.equal(blobStore.kind, 'r2'); assert.equal(typeof blobStore.presignPut, 'function');
const u1 = blobStore.presignPut!('k');
doc = { ...doc, R2_ACCESS_KEY_ID: { value: 'id2' } };
await sc.reload();
const u2 = blobStore.presignPut!('k');
assert.notEqual(u1, u2); assert.ok(u2.includes('id2')); assert.ok(!u1.includes('id2'));
doc = { ...doc, R2_ACCESS_KEY_ID: { value: '' } };
await sc.reload();
assert.equal(blobStore.kind, 'firestore'); assert.equal(blobStore.presignPut, undefined);
console.log('ok  R2 client rebuilt on key change, dropped when key removed');

// 4. VAPID pair rebuilt
const webpush = (await import('node:module')).createRequire(import.meta.url)('web-push');
const v = webpush.generateVAPIDKeys();
assert.equal(push.pushPublicKey(), null);
doc = { ...doc, VAPID_PUBLIC_KEY: { value: v.publicKey }, VAPID_PRIVATE_KEY: { value: v.privateKey } };
await sc.reload();
assert.equal(push.pushPublicKey(), v.publicKey);
doc = { ...doc, VAPID_PRIVATE_KEY: { value: 'garbage' } };
await sc.reload();
assert.equal(push.pushPublicKey(), null);
console.log('ok  VAPID rebuilt (and switched off when invalid)');

// 5. a failed read keeps the last known keys; throttle
doc = { FIREBASE_API_KEY: { value: 'fb-portal' } }; await sc.reload();
let calls = 0; sc.__test.setLoader(async () => { calls++; throw new Error('down'); });
await sc.reload(); assert.equal(sc.getKey('FIREBASE_API_KEY'), 'fb-portal');
sc.__test.setLoader(async () => { calls++; return doc; }); calls = 0;
await sc.reload(); await sc.reloadThrottled(); await sc.reloadThrottled(); assert.equal(calls, 1);
console.log('ok  read failure keeps keys, throttle holds');

// 6. endpoint: sources only, never values
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-cfg-'));
fs.symlinkSync(path.join(ROOT, 'dist'), path.join(work, 'dist'));
fs.copyFileSync(path.join(ROOT, 'firebase-applet-config.json'), path.join(work, 'firebase-applet-config.json'));
const PORT = 3188;
const srv = spawn('node', [path.join(ROOT, 'dist/server.cjs')], { cwd: work, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PORT: String(PORT), NODE_ENV: 'production', DISABLE_FIRESTORE: '1', SESSION_SECRET: 't', VIRUSTOTAL_API_KEY: 'SECRET-VT-VALUE-123', FIREBASE_SERVICE_ACCOUNT: '' } });
let logs = ''; srv.stdout.on('data', (d) => (logs += d)); srv.stderr.on('data', (d) => (logs += d));
try {
  let r: Response | null = null;
  for (let i = 0; i < 50; i++) { try { r = await fetch(`http://127.0.0.1:${PORT}/api/config-status`); break; } catch { await new Promise((x) => setTimeout(x, 200)); } }
  assert.ok(r); const text = await r!.text(); const j = JSON.parse(text);
  assert.equal(r!.status, 200); assert.equal(j.keys.VIRUSTOTAL_API_KEY, 'env'); assert.equal(j.keys.R2_SECRET_ACCESS_KEY, 'missing');
  for (const val of Object.values(j.keys)) assert.ok(['portal', 'env', 'missing'].includes(val as string));
  assert.ok(!text.includes('SECRET-VT-VALUE') && !logs.includes('SECRET-VT-VALUE'));
  let last = 200; for (let i = 0; i < 35; i++) last = (await fetch(`http://127.0.0.1:${PORT}/api/config-status`)).status;
  assert.equal(last, 429);
  console.log('ok  /api/config-status: sources only, no values in body or logs, rate-limited');
  console.log('SITE CONFIG TESTS PASSED');
} catch (e) { console.error('FAIL', e); process.exitCode = 1; }
srv.kill(); process.exit(process.exitCode || 0);
