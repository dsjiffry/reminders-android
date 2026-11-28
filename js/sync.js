// Sync to a GitHub repository (public or private) as an encrypted file.
// Only ciphertext ever leaves the device.

import { encryptJson, decryptJson, textToB64, b64ToText } from './crypto.js';
import { mergeData } from './model.js';

const CONFIG_KEY = 'reminders.sync';
export const PROVIDER_LABELS = { github: 'GitHub' };

export class SyncError extends Error {
  constructor(message, conflict = false) {
    super(message);
    this.conflict = conflict;
  }
}

export function loadSyncConfig() {
  try {
    return JSON.parse(localStorage.getItem(CONFIG_KEY)) || { provider: '' };
  } catch {
    return { provider: '' };
  }
}

// Also keep a copy in the app's SharedPreferences (native), which Android backups include.
// The password is never saved, only the provider settings and token.
export function saveSyncConfig(cfg) {
  localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
  window.Capacitor?.Plugins?.SyncStore?.set({ json: JSON.stringify(cfg) }).catch(() => {});
}

// The sync password, encrypted by the Android Keystore (native SyncSecret plugin).
// On web or when the plugin is missing, the password is kept only in memory.
export async function storeSyncPassword(password) {
  try {
    await window.Capacitor?.Plugins?.SyncSecret?.store({ password });
    return true;
  } catch {
    return false;
  }
}

export async function loadSyncPassword() {
  try {
    const result = await window.Capacitor?.Plugins?.SyncSecret?.load();
    return result?.password || '';
  } catch {
    return '';
  }
}

// After a restore onto a new install, the browser storage is empty but the native copy
// may exist. Copy it back so the settings show up. Returns true when it restored something.
export async function restoreSyncConfigIfMissing() {
  if (localStorage.getItem(CONFIG_KEY)) return false;
  const plugin = window.Capacitor?.Plugins?.SyncStore;
  if (!plugin) return false;
  try {
    const { json } = await plugin.get();
    if (!json) return false;
    JSON.parse(json); // reject anything that is not valid settings
    localStorage.setItem(CONFIG_KEY, json);
    return true;
  } catch {
    return false;
  }
}

// ---------- GitHub (Contents API) ----------

function ghUrl(cfg) {
  const path = cfg.github.path.split('/').map(encodeURIComponent).join('/');
  return `https://api.github.com/repos/${encodeURIComponent(cfg.github.owner)}/${encodeURIComponent(cfg.github.repo)}/contents/${path}`;
}

function ghHeaders(cfg) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${cfg.github.token}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

async function ghPull(cfg) {
  const branch = encodeURIComponent(cfg.github.branch || 'main');
  const res = await fetch(`${ghUrl(cfg)}?ref=${branch}`, { headers: ghHeaders(cfg) });
  if (res.status === 404) return { text: null, meta: {} };
  if (!res.ok) throw new SyncError(`GitHub read failed (${res.status}). Check owner, repo, path and token.`);
  const json = await res.json();
  return { text: b64ToText(json.content.replace(/\s/g, '')), meta: { sha: json.sha } };
}

async function ghPush(cfg, text, meta) {
  const body = {
    message: 'Update reminders sync',
    content: textToB64(text),
    branch: cfg.github.branch || 'main',
  };
  if (meta.sha) body.sha = meta.sha;
  const res = await fetch(ghUrl(cfg), {
    method: 'PUT',
    headers: { ...ghHeaders(cfg), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status === 409 || res.status === 422) throw new SyncError('GitHub copy changed during sync.', true);
  if (!res.ok) throw new SyncError(`GitHub write failed (${res.status}). The token needs Contents read and write access.`);
}

const PROVIDERS = {
  github: { pull: (cfg) => ghPull(cfg), push: (cfg, text, meta) => ghPush(cfg, text, meta) },
};

// Compares two data objects regardless of key order.
// (The encrypted text changes on every write, so the comparison is made on the plain data.)
export function sameData(a, b) {
  return stableJson(forSync(a)) === stableJson(forSync(b));
}

// Only shared fields go to the repo. notifiedFor records which reminder THIS phone
// already alerted, so it stays on the device.
export function forSync(data) {
  const notes = {};
  for (const [id, n] of Object.entries(data.notes || {})) {
    const reminders = (n.reminders || []).map((r) => ({ ...r, notifiedFor: null }));
    notes[id] = { ...n, notifiedFor: null, reminders };
  }
  return { ...data, notes };
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

// Pull, merge with local data, encrypt, push. Returns the merged data.
// If the remote copy changed while we were syncing, retry (up to 3 times).
export async function syncNow({ data, password, config }) {
  const provider = PROVIDERS[config.provider];
  if (!provider) throw new SyncError('Choose GitHub as the sync location first.');
  if (!password) throw new SyncError('Enter your sync password first.');

  for (let attempt = 1; ; attempt++) {
    const { text: remoteText, meta } = await provider.pull(config);
    const remote = remoteText ? await decryptJson(remoteText, password) : null;
    const merged = remote ? mergeData(data, remote) : data;
    // Nothing new on either side: skip the write so the repo gets no commit.
    if (remote && sameData(merged, remote)) return merged;
    const encrypted = await encryptJson(forSync(merged), password);
    try {
      await provider.push(config, encrypted, meta);
      return merged;
    } catch (err) {
      if (!(err instanceof SyncError && err.conflict) || attempt >= 3) throw err;
    }
  }
}
