import assert from 'node:assert/strict';
import { API_BASE, cleanApiUrl, refreshApiBase } from '../src/lib/apiBase';
import * as base from '../src/lib/apiBase';

assert.equal(cleanApiUrl('https://a.onrender.com/x/'), 'https://a.onrender.com');
for (const bad of ['http://a.onrender.com', 'https://onrender.com.evil.com', 'https://evilonrender.com', 'https://u:p@a.onrender.com', '', 'nope', null]) {
  assert.equal(cleanApiUrl(bad), '', String(bad));
}

const reply = (body: unknown, ok = true) => {
  globalThis.fetch = (async () => ({ ok, json: async () => body })) as any;
};
assert.equal(API_BASE, '');
reply({ url: 'https://new.onrender.com' });
await refreshApiBase(true);
assert.equal(base.API_BASE, 'https://new.onrender.com');
assert.equal(base.apiUrl('/api/health'), 'https://new.onrender.com/api/health');
for (const [body, ok] of [[{ url: '' }, true], [{ url: 'https://evil.com' }, true], [{ url: 'https://x.onrender.com' }, false]] as const) {
  reply(body, ok);
  await refreshApiBase(true);
  assert.equal(base.API_BASE, 'https://new.onrender.com');
}
globalThis.fetch = (async () => { throw new Error('offline'); }) as any;
await refreshApiBase(true);
assert.equal(base.API_BASE, 'https://new.onrender.com');
console.log('api-base: all checks passed');
