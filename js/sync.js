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

// The GitHub access token is a secret. It lives only in the Android Keystore (SyncSecret plugin, see
// below) and in memory. It is never written to localStorage, to the native sync_config prefs, to logs or to
// the sync file: everything saved goes through withoutToken().
export function withoutToken(cfg) {
  const out = { ...(cfg && typeof cfg === 'object' ? cfg : {}) };
  if (out.github && typeof out.github === 'object') {
    const { token, ...rest } = out.github; // eslint-disable-line no-unused-vars
    out.github = rest;
  }
  return out;
}

export const tokenOf = (cfg) => (typeof cfg?.github?.token === 'string' ? cfg.github.token.trim() : '');

// The same settings with the in-memory token added (a blank token changes nothing).
export function withToken(cfg, token) {
  if (!token) return cfg;
  return { ...cfg, github: { ...(cfg?.github || {}), token } };
}

// Settings without the token. A token left in storage by an older version is not returned here:
// loadTokenAndMigrate() moves it into the Keystore.
export function loadSyncConfig() {
  try {
    const cfg = JSON.parse(localStorage.getItem(CONFIG_KEY));
    return cfg && typeof cfg === 'object' ? withoutToken(cfg) : { provider: '' };
  } catch {
    return { provider: '' };
  }
}

// Saves the settings (never the token) in browser storage and as a copy in the app's native
// SharedPreferences. Resolves true when both writes worked. keepToken is only for the state where an old plain
// copy of the token could not be moved into secure storage: the browser-storage copy then keeps its token so
// that it is not lost (the native copy never holds one).
function persistConfig(cfg, keepToken = false) {
  const safe = withoutToken(cfg);
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(keepToken ? cfg : safe));
  } catch {
    return Promise.resolve(false);
  }
  const plugin = window.Capacitor?.Plugins?.SyncStore;
  if (!plugin) return Promise.resolve(true);
  try {
    return plugin.set({ json: JSON.stringify(safe) }).then(() => true, () => false);
  } catch {
    return Promise.resolve(false);
  }
}

export function saveSyncConfig(cfg) {
  persistConfig(cfg);
}

// The sync password and the GitHub token, each encrypted by the Android Keystore (native SyncSecret plugin).
// On web or when the plugin is missing nothing is saved: the secrets stay in memory for the session.
function secretPlugin() {
  return window.Capacitor?.Plugins?.SyncSecret;
}

export async function storeSyncPassword(password) {
  try {
    await window.Capacitor?.Plugins?.SyncSecret?.store({ password });
    return true;
  } catch {
    return false;
  }
}

export async function clearSyncPassword() {
  try {
    await window.Capacitor?.Plugins?.SyncSecret?.clear();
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

// Resolves true only when the token really reached secure storage.
export async function storeSyncToken(token) {
  const plugin = secretPlugin();
  if (!plugin?.storeToken || !token) return false;
  try {
    await plugin.storeToken({ token });
    return true;
  } catch {
    return false;
  }
}

// Reads the saved token. unreadable is true when the read itself failed (Keystore busy, early boot): that says
// nothing about whether a token is saved, so it is not the same as { token: '' } (nothing saved, or the key is
// gone after a restore onto another phone, where the user types the token again).
export async function readSyncToken() {
  const plugin = secretPlugin();
  if (!plugin?.loadToken) return { token: '', unreadable: false };
  try {
    const result = await plugin.loadToken();
    return { token: typeof result?.token === 'string' ? result.token : '', unreadable: false };
  } catch {
    return { token: '', unreadable: true };
  }
}

// Just the token: '' for nothing saved and for an unreadable store alike.
export async function loadSyncToken() {
  return (await readSyncToken()).token;
}

export async function clearSyncToken() {
  const plugin = secretPlugin();
  if (!plugin?.clearToken) return false;
  try {
    await plugin.clearToken();
    return true;
  } catch {
    return false;
  }
}

// What is still missing before a sync can run ([] when ready), and the words for the status line.
export function missingSecrets(config, password) {
  const missing = [];
  if (config?.provider === 'github' && !tokenOf(config)) missing.push('token');
  if (!password) missing.push('password');
  return missing;
}

export function missingSecretsText(missing) {
  if (missing.includes('token') && missing.includes('password')) return 'Enter your GitHub token and sync password in settings first.';
  if (missing.includes('token')) return 'Enter your GitHub token in settings first.';
  return 'Enter your sync password in settings first.';
}

export const TOKEN_UNREADABLE_TEXT = 'The saved GitHub token could not be read just now. Sync is paused and will try again the next time you open the app.';
export const TOKEN_NOT_SAVED_TEXT = 'Token not saved: this phone could not store it securely. It is kept until the app closes.';

// Why a sync cannot start yet, as a line for the status area ('' when it can, and when sync is off).
// tokenUnreadable: the saved token exists but could not be read this time. The user is not asked to type it again.
export function syncBlockedText(config, password, tokenUnreadable = false) {
  if (!config?.provider) return '';
  if (tokenUnreadable && config.provider === 'github' && !tokenOf(config)) return TOKEN_UNREADABLE_TEXT;
  const missing = missingSecrets(config, password);
  return missing.length ? missingSecretsText(missing) : '';
}

// What to do with the token at startup. Versions before 1.1.17 kept it in plain text in localStorage and in
// the native sync_config prefs. The secure copy wins when it exists; otherwise a plain copy (browser storage
// first) is moved there. storeFirst: the secure copy must be written before the plain ones may be deleted.
export function planTokenMigration({ localConfig, nativeConfig, secureToken }) {
  const plain = tokenOf(localConfig) || tokenOf(nativeConfig);
  const secure = typeof secureToken === 'string' ? secureToken : '';
  if (secure) return { token: secure, storeFirst: false, plainFound: !!plain };
  if (plain) return { token: plain, storeFirst: true, plainFound: true };
  return { token: '', storeFirst: false, plainFound: false };
}

// Writes the token to secure storage and reads it back: true only when what comes back is the same token.
async function storeAndVerify(io, token) {
  if (!(await io.storeSecure(token))) return false;
  try {
    return (await io.loadSecure()) === token;
  } catch {
    return false;
  }
}

// Runs the plan against the real storage (or a stand-in in tests). io:
//   readLocal() -> parsed browser-storage settings or null (raw, may hold an old token)
//   readNative() -> Promise of the parsed native settings or null (raw)
//   loadSecure() -> Promise of the secure token ('' if none saved); rejects when it could not be read
//   storeSecure(token) -> Promise<boolean>
//   writeConfig(cfg) -> Promise<boolean>   saves cfg without any token in both places
// Returns { token, plainRemains, unreadable }.
//   plainRemains: an old plain copy could not be removed (the Keystore did not keep the token, or a write failed);
//     the token still works this session, and the move is tried again at the next start.
//   unreadable: the secure copy could not be read. Nothing is moved or deleted then, so an old plain copy can
//     never replace a good secure token; the token stays blank (sync off) and the caller tries again later.
// Nothing is deleted before the secure copy is stored and read back.
export async function loadTokenAndMigrate(io) {
  const localConfig = io.readLocal();
  const nativeConfig = await io.readNative();
  let secureToken = '';
  try {
    secureToken = await io.loadSecure();
  } catch {
    const plainFound = !!(tokenOf(localConfig) || tokenOf(nativeConfig));
    return { token: '', plainRemains: plainFound, unreadable: true };
  }
  const plan = planTokenMigration({ localConfig, nativeConfig, secureToken });
  if (!plan.plainFound) return { token: plan.token, plainRemains: false, unreadable: false };
  if (plan.storeFirst && !(await storeAndVerify(io, plan.token))) {
    return { token: plan.token, plainRemains: true, unreadable: false };
  }
  const base = withoutToken(localConfig || nativeConfig);
  const written = await io.writeConfig(base);
  return { token: plan.token, plainRemains: !written, unreadable: false };
}

// Save and Sync now. The token goes to secure storage first; the settings are written without it only after that
// worked. cfg: the settings with the in-memory token; typed: the token typed in the form ('' keeps the saved one);
// state: { plainRemains, unreadable } from startup. io adds writeConfigKeepPlain(cfg) to the startup io: it saves
// the settings and leaves an old plain copy of the token in place.
// Returns { stored, state }. stored: true when the token reached secure storage, false when it was tried and failed
// (it then lives in memory only, or in the old plain copy), null when there was nothing to store.
export async function saveSettingsAndToken({ cfg, typed, state, io }) {
  const hadPlain = !!state?.plainRemains;
  let unreadable = !!state?.unreadable;
  // A blank field keeps the saved token. Only an old plain copy that was never moved needs storing again.
  const toStore = typed || (hadPlain ? tokenOf(cfg) : '');
  const stored = toStore ? await storeAndVerify(io, toStore) : null;
  if (stored) unreadable = false;
  if (hadPlain && stored !== true) {
    await io.writeConfigKeepPlain(cfg);
    return { stored, state: { plainRemains: true, unreadable } };
  }
  const written = await io.writeConfig(withoutToken(cfg));
  return { stored, state: { plainRemains: hadPlain && !written, unreadable } };
}

// Forget saved token: removes the secure copy and every plain copy. cleared: the secure copy is gone (or there was
// no secure storage). written: the settings were rewritten without a token.
export async function forgetSavedToken({ cfg, state, io }) {
  const cleared = await io.clearSecure();
  const written = await io.writeConfig(withoutToken(cfg));
  return {
    cleared,
    written,
    state: { plainRemains: !!state?.plainRemains && !written, unreadable: cleared ? false : !!state?.unreadable },
  };
}

function realTokenIo() {
  const readLocal = () => {
    try {
      const cfg = JSON.parse(localStorage.getItem(CONFIG_KEY));
      return cfg && typeof cfg === 'object' ? cfg : null;
    } catch {
      return null;
    }
  };
  const readNative = async () => {
    const plugin = window.Capacitor?.Plugins?.SyncStore;
    if (!plugin) return null;
    try {
      const { json } = await plugin.get();
      const cfg = json ? JSON.parse(json) : null;
      return cfg && typeof cfg === 'object' ? cfg : null;
    } catch {
      return null;
    }
  };
  return {
    readLocal,
    readNative,
    async loadSecure() {
      const r = await readSyncToken();
      if (r.unreadable) throw new Error('The saved token could not be read');
      return r.token;
    },
    storeSecure: storeSyncToken,
    // Without a secure store there is nothing to remove.
    clearSecure: async () => (secretPlugin()?.clearToken ? clearSyncToken() : true),
    writeConfig: (cfg) => persistConfig(cfg),
    // The settings are saved and the plain token already in storage stays (or is replaced by the one in cfg).
    async writeConfigKeepPlain(cfg) {
      const plain = tokenOf(cfg) || tokenOf(readLocal()) || tokenOf(await readNative());
      return persistConfig(withToken(withoutToken(cfg), plain), true);
    },
  };
}

// Startup: returns the token to use in memory, moving an old plain-text copy into secure storage first.
export const loadSyncTokenAtStartup = () => loadTokenAndMigrate(realTokenIo());
export const saveSettingsWithToken = (args) => saveSettingsAndToken({ ...args, io: realTokenIo() });
export const forgetToken = (args) => forgetSavedToken({ ...args, io: realTokenIo() });

// If browser storage is empty but the native copy exists (for example the WebView data was cleared), copy it back
// without any token so the settings show up. The native prefs (sync_config) are excluded from backups, so after a
// restore onto a new phone owner and repo come back only when the WebView data itself was restored; otherwise
// they are typed again.
export async function restoreSyncConfigIfMissing() {
  if (localStorage.getItem(CONFIG_KEY)) return false;
  const plugin = window.Capacitor?.Plugins?.SyncStore;
  if (!plugin) return false;
  try {
    const { json } = await plugin.get();
    if (!json) return false;
    const cfg = JSON.parse(json); // reject anything that is not valid settings
    if (!cfg || typeof cfg !== 'object') return false;
    localStorage.setItem(CONFIG_KEY, JSON.stringify(withoutToken(cfg)));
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

// Reads the file. Only a 404 means "no remote file yet". GitHub answers 200 with an empty
// body and encoding "none" for files of 1 to 100 MB, so that case re-reads the raw text.
// cache: 'no-store' because GitHub sends max-age=60, and a stale sha causes 409 conflicts.
export async function ghPull(cfg) {
  const branch = encodeURIComponent(cfg.github.branch || 'main');
  const url = `${ghUrl(cfg)}?ref=${branch}`;
  const res = await fetch(url, { headers: ghHeaders(cfg), cache: 'no-store' });
  if (res.status === 404) return { text: null, meta: {} };
  if (!res.ok) throw new SyncError(`GitHub read failed (${res.status}). Check owner, repo, path and token.`);
  const json = await res.json();
  if (Array.isArray(json) || typeof json?.sha !== 'string') {
    throw new SyncError('The sync path on GitHub is a folder, not a file.');
  }
  const content = typeof json.content === 'string' ? json.content.replace(/\s/g, '') : '';
  if (json.encoding === 'base64' && content) return { text: b64ToText(content), meta: { sha: json.sha } };
  if (!content && !(json.size > 0) && json.encoding !== 'none') return { text: '', meta: { sha: json.sha } };
  // Large file (or unknown encoding): ask for the raw text instead.
  const raw = await fetch(url, {
    headers: { ...ghHeaders(cfg), Accept: 'application/vnd.github.raw+json' },
    cache: 'no-store',
  });
  if (!raw.ok) throw new SyncError(`GitHub read failed (${raw.status}). Check owner, repo, path and token.`);
  const text = await raw.text();
  // The listing said there is content, so an empty answer is a failed read. Treating it as an empty remote file
  // would let the next push replace the real copy.
  if (!text) throw new SyncError('GitHub returned an empty file. Try again.');
  return { text, meta: { sha: json.sha } };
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
  if (config.provider === 'github' && !tokenOf(config)) throw new SyncError('Enter your GitHub token first.');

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
