// Base URL of the MakeTransfer backend.
// - Empty (default): same origin (local dev, or when the server also serves the site).
// - On Firebase Hosting the address comes from the Make hub at runtime. The page never waits for it:
//   it starts with the last saved (or build-time VITE_API_BASE_URL) address and refreshes in the background.
const LOOKUP_URL = 'https://maketools-api.onrender.com/api/site-url/maketransfer';
const SAVE_KEY = 'maketransfer_api_url';

const BUILD_URL: string = ((import.meta as any).env?.VITE_API_BASE_URL || '').replace(/\/+$/, '');

/** The origin of an https address on onrender.com, or '' for anything else. */
export function cleanApiUrl(value: unknown): string {
  if (typeof value !== 'string') return '';
  try {
    const url = new URL(value.trim());
    const ok = url.protocol === 'https:' && url.hostname.endsWith('.onrender.com') && !url.username && !url.password;
    return ok ? url.origin : '';
  } catch {
    return '';
  }
}

// Only look up when the site really calls Render: a build pointing at onrender.com, or a page on
// Firebase Hosting. Local development and a server that serves its own page stay as they are.
const USE_LOOKUP = BUILD_URL
  ? !!cleanApiUrl(BUILD_URL)
  : typeof window !== 'undefined' && /\.(web\.app|firebaseapp\.com)$/.test(window.location.hostname);

function savedUrl(): string {
  try {
    return cleanApiUrl(localStorage.getItem(SAVE_KEY));
  } catch {
    return '';
  }
}

// `let`, so every file that imports API_BASE sees the new address after a refresh.
export let API_BASE: string = (USE_LOOKUP && savedUrl()) || BUILD_URL;

export function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

/** Ask the hub for the current address. Keeps the current one if the lookup fails or is empty. */
export async function refreshApiBase(enabled: boolean = USE_LOOKUP): Promise<void> {
  if (!enabled) return;
  try {
    const controller = new AbortController();
    // The hub is on a free plan and can take about a minute to wake up.
    const timer = setTimeout(() => controller.abort(), 75000);
    const res = await fetch(LOOKUP_URL, { signal: controller.signal, cache: 'no-store' }).finally(() => clearTimeout(timer));
    if (!res.ok) return;
    const next = cleanApiUrl((await res.json())?.url);
    if (!next) return;
    try {
      localStorage.setItem(SAVE_KEY, next);
    } catch {}
    API_BASE = next;
  } catch {}
}
