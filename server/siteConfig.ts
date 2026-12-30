// Keys managed from the Make admin portal.
// Source of truth: Firestore document make_config/maketransfer in project "makebytechd" (read with the Admin SDK and the
// FIREBASE_SERVICE_ACCOUNT env var). Each field is KEY_NAME: { value, updatedAt }; fields starting with "_" are ignored.
// A key missing there falls back to the env var of the same name. Values are never logged or returned.
import { initializeApp, cert, getApps, getApp, type App } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

export const SITE_NAME = 'maketransfer';
export const PORTAL_PROJECT = 'makebytechd';
/** The API keys / credentials this project uses. */
export const MANAGED_KEYS = [
  'VIRUSTOTAL_API_KEY',
  'FIREBASE_API_KEY',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'VAPID_PUBLIC_KEY',
  'VAPID_PRIVATE_KEY',
] as const;
export type KeyName = (typeof MANAGED_KEYS)[number];
export type KeySource = 'portal' | 'env' | 'missing';

const REFRESH_MS = 60_000;
const MIN_RELOAD_MS = 10_000;
const LOAD_TIMEOUT_MS = 8_000;

type Loader = () => Promise<Record<string, unknown> | null>;
let loader: Loader = adminLoader;
let portal = new Map<string, string>();
let lastLoadAt = 0;
let inflight: Promise<void> | null = null;
let warned = false;
const listeners: Array<(changed: string[]) => void> = [];

let adminApp: App | null | undefined;
function getAdminApp(): App | null {
  if (adminApp !== undefined) return adminApp;
  const raw = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  if (!raw) return (adminApp = null);
  try {
    const json = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    const sa = JSON.parse(json);
    if (typeof sa.private_key === 'string') sa.private_key = sa.private_key.replace(/\\n/g, '\n');
    const name = 'make-portal';
    adminApp = getApps().some((a) => a.name === name) ? getApp(name) : initializeApp({ credential: cert(sa), projectId: PORTAL_PROJECT }, name);
  } catch {
    adminApp = null;
    console.warn('[site-config] FIREBASE_SERVICE_ACCOUNT could not be read; using env vars only.');
  }
  return adminApp;
}

async function adminLoader(): Promise<Record<string, unknown> | null> {
  const app = getAdminApp();
  if (!app) return null;
  const snap = await getFirestore(app).collection('make_config').doc('maketransfer').get();
  return snap.exists ? ((snap.data() as Record<string, unknown>) || {}) : {};
}

function parse(data: Record<string, unknown>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, field] of Object.entries(data)) {
    if (name.startsWith('_')) continue;
    const v = field && typeof field === 'object' ? (field as any).value : undefined;
    if (typeof v === 'string' && v.trim()) out.set(name, v.trim());
  }
  return out;
}

async function doLoad(): Promise<void> {
  let data: Record<string, unknown> | null;
  try {
    data = await Promise.race([
      loader(),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), LOAD_TIMEOUT_MS).unref?.()),
    ]);
  } catch {
    if (!warned) { warned = true; console.warn('[site-config] Could not read the portal config; keeping the last known keys.'); }
    return; // keep what we had
  }
  warned = false;
  lastLoadAt = Date.now();
  if (data === null) return; // portal not configured here: env only
  const next = parse(data);
  const changed: string[] = [];
  for (const k of new Set([...portal.keys(), ...next.keys()])) if (portal.get(k) !== next.get(k)) changed.push(k);
  portal = next;
  if (changed.length) for (const fn of listeners) { try { fn(changed); } catch { /* a listener must not break reloading */ } }
}

/** Reload now (shares one in-flight load). */
export function reload(): Promise<void> {
  if (!inflight) inflight = doLoad().finally(() => { inflight = null; });
  return inflight;
}
/** Reload unless one happened in the last 10 seconds. */
export function reloadThrottled(): Promise<void> {
  return Date.now() - lastLoadAt < MIN_RELOAD_MS ? Promise.resolve() : reload();
}

export function getKey(name: string): string | undefined {
  const p = portal.get(name);
  if (p) return p;
  const e = (process.env[name] || '').trim();
  return e || undefined;
}
export function keySource(name: string): KeySource {
  if (portal.get(name)) return 'portal';
  return (process.env[name] || '').trim() ? 'env' : 'missing';
}
export function keyStatus(): Record<string, KeySource> {
  const out: Record<string, KeySource> = {};
  for (const k of MANAGED_KEYS) out[k] = keySource(k);
  return out;
}

/** Called with the names of keys whose value changed (added, changed or removed in the portal). */
export function onKeysChanged(fn: (changed: string[]) => void) { listeners.push(fn); }

let timer: NodeJS.Timeout | null = null;
export async function startSiteConfig(): Promise<void> {
  await reload();
  if (!timer) { timer = setInterval(() => void reload(), REFRESH_MS); timer.unref(); }
}

// test hooks
export const __test = {
  setLoader(l: Loader) { loader = l; lastLoadAt = 0; },
  reset() { portal = new Map(); lastLoadAt = 0; listeners.length = 0; loader = adminLoader; },
};
