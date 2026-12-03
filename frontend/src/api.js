// One fetch path for the app: plain-language errors, a report cache (back/forward and revisits are instant),
// and the small things kept in localStorage (recent players, region, goals).

const OFFLINE = "Couldn't reach the server. Try again in a moment.";

async function request(url, { method = 'GET', body, timeout = 60000 } = {}) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout)
    });
  } catch (e) {
    throw new Error(e.name === 'TimeoutError' ? 'The server took too long to answer. Try again.' : OFFLINE);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || (res.status >= 500 ? OFFLINE : `Request failed (${res.status}).`));
  return { status: res.status, data };
}

const enc = encodeURIComponent;
export const playerKey = (region, name, tag) => `${region}/${name}#${tag}`.toLowerCase();
export const reportPath = (region, name, tag) => `/p/${enc(region)}/${enc(name)}/${enc(tag)}`;
const apiPath = (region, name, tag) => `/api/coaching/${enc(region)}/${enc(name)}/${enc(tag)}`;

// Download progress goes to whoever is watching that player now (a page can remount mid-download)
const watchers = new Map(); // key -> Set of callbacks
const emit = (key, p) => watchers.get(key)?.forEach(fn => fn(p));
export function watchProgress(region, name, tag, fn) {
  const key = playerKey(region, name, tag);
  if (!watchers.has(key)) watchers.set(key, new Set());
  watchers.get(key).add(fn);
  return () => watchers.get(key).delete(fn);
}

/** Polls a background match download until it ends. Resolves with the final progress. */
async function waitForSync(region, name, tag) {
  for (;;) {
    await new Promise(r => setTimeout(r, 1500));
    const { data: p } = await request(`/api/ingest/progress/${enc(`${name}#${tag}`.toLowerCase())}`);
    emit(playerKey(region, name, tag), p);
    if (p.status === 'completed') return p;
    if (p.status === 'error') throw new Error(p.error || 'Sync failed. Check the Riot ID and region, then try again.');
  }
}

const pending = new Map(); // key -> promise, so a hover prefetch and the click share one request
const loaded = new Map();  // key -> report

/** The report if it is already in memory (renders with no loading state at all). */
export const peekReport = (region, name, tag) => loaded.get(playerKey(region, name, tag)) || null;

export function loadReport(region, name, tag) {
  const key = playerKey(region, name, tag);
  if (loaded.has(key)) return Promise.resolve(loaded.get(key));
  if (!pending.has(key)) {
    pending.set(key, (async () => {
      let r = await request(apiPath(region, name, tag));
      if (r.status === 202) {
        // First visit: the server downloads history in the background; we poll and then ask again
        emit(key, r.data.progress);
        await waitForSync(region, name, tag);
        r = await request(apiPath(region, name, tag));
        if (r.status === 202) throw new Error('No supported matches yet (competitive, unrated or premier).');
      }
      loaded.set(key, r.data);
      return r.data;
    })().finally(() => pending.delete(key)));
  }
  return pending.get(key);
}

/** Pulls matches played since the last download, then the rebuilt report. Resolves { report, added }. */
export async function refreshMatches(region, name, tag) {
  await request(`/api/ingest/${enc(region)}/${enc(name)}/${enc(tag)}`, { method: 'POST' });
  const done = await waitForSync(region, name, tag);
  loaded.delete(playerKey(region, name, tag));
  return { report: await loadReport(region, name, tag), added: done.processed || 0 };
}

export const getAiDebrief = (region, name, tag) =>
  request(`${apiPath(region, name, tag)}/debrief`, { timeout: 30000 }).then(r => r.data);

export const askCoach = (region, riotId, messages) =>
  request('/api/coaching/chat', { method: 'POST', body: { region, riotId, messages }, timeout: 30000 }).then(r => r.data.reply);

// ---- localStorage: never required, so every failure (private mode, full quota) is ignored ----
const read = (k, fallback) => { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } };
const write = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* not kept */ } };

export const store = {
  recent: () => read('vc:recent', []),
  addRecent: p => write('vc:recent', [p, ...read('vc:recent', []).filter(x => x.key !== p.key)].slice(0, 6)),
  region: () => read('vc:region', 'ap'),
  setRegion: r => write('vc:region', r),
  goal: player => read(`vc:goal:${player}`, null),
  setGoal: (player, goal) => write(`vc:goal:${player}`, goal)
};
