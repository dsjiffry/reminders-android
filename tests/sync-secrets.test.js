// The GitHub token must live only in secure storage and memory. These tests cover the pure parts:
// stripping the token from saved settings, the one-time move of an old plain-text token into the Keystore,
// and loading when the secret is missing or unreadable (for example after a restore onto another phone).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  withoutToken, withToken, tokenOf, loadSyncConfig, saveSyncConfig, restoreSyncConfigIfMissing,
  planTokenMigration, loadTokenAndMigrate, storeSyncToken, loadSyncToken, readSyncToken, clearSyncToken,
  missingSecrets, missingSecretsText, syncBlockedText, TOKEN_UNREADABLE_TEXT, syncNow, SyncError,
  saveSettingsAndToken, saveSettingsWithToken, forgetSavedToken, forgetToken, loadSyncTokenAtStartup,
} from '../js/sync.js';

const FAKE = 'ghp_FAKE_TEST_TOKEN';
const cfgWith = (token) => ({ provider: 'github', github: { owner: 'o', repo: 'r', branch: 'main', path: 'p.json', ...(token ? { token } : {}) } });

// A stand-in for browser storage and the native plugins, installed per test.
function stage({ local = null, native = null, plugins = {} } = {}) {
  const store = new Map();
  if (local) store.set('reminders.sync', JSON.stringify(local));
  const native_ = { json: native ? JSON.stringify(native) : undefined, sets: [] };
  const ls = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: ls, configurable: true, writable: true });
  globalThis.window = {
    Capacitor: {
      Plugins: {
        SyncStore: {
          get: async () => ({ json: native_.json }),
          set: async ({ json }) => { native_.json = json; native_.sets.push(json); },
        },
        ...plugins,
      },
    },
  };
  return { store, native: native_ };
}
const noPlugins = () => { globalThis.window = { Capacitor: { Plugins: {} } }; };

test('withoutToken drops only the token and does not touch the input', () => {
  const input = cfgWith(FAKE);
  const out = withoutToken(input);
  assert.equal(out.github.token, undefined);
  assert.deepEqual(out, cfgWith());
  assert.equal(input.github.token, FAKE);
  assert.deepEqual(withoutToken(null), {});
  assert.deepEqual(withoutToken({ provider: '' }), { provider: '' });
});

test('withToken adds the in-memory token and ignores a blank one', () => {
  assert.equal(withToken(cfgWith(), FAKE).github.token, FAKE);
  assert.equal(withToken({ provider: '' }, FAKE).github.token, FAKE);
  const same = cfgWith();
  assert.equal(withToken(same, ''), same);
});

test('tokenOf trims and ignores non-strings', () => {
  assert.equal(tokenOf(cfgWith('  abc  ')), 'abc');
  assert.equal(tokenOf({ github: { token: 5 } }), '');
  assert.equal(tokenOf(null), '');
  assert.equal(tokenOf({}), '');
});

test('saveSyncConfig never writes the token to browser storage or native prefs', async () => {
  const s = stage();
  saveSyncConfig(cfgWith(FAKE));
  await new Promise((r) => setImmediate(r));
  assert.ok(s.store.get('reminders.sync'));
  assert.ok(!s.store.get('reminders.sync').includes(FAKE));
  assert.equal(s.native.sets.length, 1);
  assert.ok(!s.native.sets[0].includes(FAKE));
  assert.equal(JSON.parse(s.native.sets[0]).github.repo, 'r'); // the other settings are kept
});

test('loadSyncConfig does not return a token left by an older version', () => {
  stage({ local: cfgWith(FAKE) });
  const cfg = loadSyncConfig();
  assert.equal(cfg.github.token, undefined);
  assert.equal(cfg.github.owner, 'o');
});

test('loadSyncConfig survives missing or broken stored settings', () => {
  const s = stage();
  assert.deepEqual(loadSyncConfig(), { provider: '' });
  s.store.set('reminders.sync', '{not json');
  assert.deepEqual(loadSyncConfig(), { provider: '' });
  s.store.set('reminders.sync', '5');
  assert.deepEqual(loadSyncConfig(), { provider: '' });
});

test('restoring settings from the native copy leaves the token out', async () => {
  const s = stage({ native: cfgWith(FAKE) });
  assert.equal(await restoreSyncConfigIfMissing(), true);
  assert.ok(!s.store.get('reminders.sync').includes(FAKE));
  assert.equal(JSON.parse(s.store.get('reminders.sync')).github.repo, 'r');
});

test('planTokenMigration: a plain token with no secure copy is stored first', () => {
  assert.deepEqual(
    planTokenMigration({ localConfig: cfgWith(FAKE), nativeConfig: null, secureToken: '' }),
    { token: FAKE, storeFirst: true, plainFound: true },
  );
  // browser storage wins over the native copy
  assert.equal(planTokenMigration({ localConfig: cfgWith('A'), nativeConfig: cfgWith('B'), secureToken: '' }).token, 'A');
  // native copy alone is enough
  assert.equal(planTokenMigration({ localConfig: null, nativeConfig: cfgWith('B'), secureToken: undefined }).token, 'B');
});

test('planTokenMigration: the secure copy wins and an old plain copy is just deleted', () => {
  assert.deepEqual(
    planTokenMigration({ localConfig: cfgWith('OLD'), nativeConfig: cfgWith('OLD'), secureToken: 'NEW' }),
    { token: 'NEW', storeFirst: false, plainFound: true },
  );
});

test('planTokenMigration: nothing anywhere means no token and nothing to do', () => {
  assert.deepEqual(
    planTokenMigration({ localConfig: cfgWith(), nativeConfig: null, secureToken: '' }),
    { token: '', storeFirst: false, plainFound: false },
  );
  assert.deepEqual(
    planTokenMigration({ localConfig: null, nativeConfig: null, secureToken: 'S' }),
    { token: 'S', storeFirst: false, plainFound: false },
  );
});

// A stand-in for the startup/save storage. secure is the Keystore: storeOk false refuses writes, readBack replaces
// what a read after a store returns, unreadable makes every read reject.
function fakeIo({ local = null, native = null, secure = '', storeOk = true, writeOk = true, readBack, unreadable = false, clearOk = true } = {}) {
  const log = [];
  const io = {
    log,
    secure,
    readLocal: () => local,
    readNative: async () => native,
    loadSecure: async () => {
      if (unreadable) throw new Error('Keystore busy');
      return io.stored && readBack !== undefined ? readBack : io.secure;
    },
    storeSecure: async (t) => {
      log.push(['store', t]);
      if (!storeOk) return false;
      io.secure = t;
      io.stored = true;
      return true;
    },
    clearSecure: async () => { log.push(['clear']); if (clearOk) io.secure = ''; return clearOk; },
    writeConfig: async (c) => { log.push(['write', c]); return writeOk; },
    writeConfigKeepPlain: async (c) => { log.push(['keep', c]); return true; },
  };
  return io;
}

test('migration: the secure copy is written before the plain copies are removed', async () => {
  const io = fakeIo({ local: cfgWith(FAKE), native: cfgWith(FAKE) });
  const out = await loadTokenAndMigrate(io);
  assert.deepEqual(out, { token: FAKE, plainRemains: false, unreadable: false });
  assert.deepEqual(io.log.map((e) => e[0]), ['store', 'write']);
  assert.equal(io.log[0][1], FAKE);
  assert.equal(JSON.stringify(io.log[1][1]).includes(FAKE), false); // saved settings have no token
  assert.equal(io.log[1][1].github.repo, 'r');
});

test('migration: if the Keystore refuses the token, nothing is deleted and sync still works this session', async () => {
  const io = fakeIo({ local: cfgWith(FAKE), storeOk: false });
  const out = await loadTokenAndMigrate(io);
  assert.deepEqual(out, { token: FAKE, plainRemains: true, unreadable: false });
  assert.deepEqual(io.log.map((e) => e[0]), ['store']); // no write, so the plain copy stays for the next try
});

test('migration: a token the Keystore does not give back is not trusted, so the plain copy stays', async () => {
  const io = fakeIo({ local: cfgWith(FAKE), readBack: '' });
  const out = await loadTokenAndMigrate(io);
  assert.deepEqual(out, { token: FAKE, plainRemains: true, unreadable: false });
  assert.deepEqual(io.log.map((e) => e[0]), ['store']); // no write: the plain copy is kept
  const wrong = fakeIo({ local: cfgWith(FAKE), readBack: 'something else' });
  assert.equal((await loadTokenAndMigrate(wrong)).plainRemains, true);
  const broken = fakeIo({ local: cfgWith(FAKE), readBack: undefined });
  broken.loadSecure = async () => { throw new Error('read back failed'); };
  assert.equal((await loadTokenAndMigrate(broken)).plainRemains, true);
});

test('migration: a failed settings write is reported so it is tried again', async () => {
  const io = fakeIo({ local: cfgWith(FAKE), writeOk: false });
  assert.deepEqual(await loadTokenAndMigrate(io), { token: FAKE, plainRemains: true, unreadable: false });
});

test('migration: a token only in the native copy is moved too', async () => {
  const io = fakeIo({ local: null, native: cfgWith(FAKE) });
  const out = await loadTokenAndMigrate(io);
  assert.deepEqual(out, { token: FAKE, plainRemains: false, unreadable: false });
  assert.deepEqual(io.log.map((e) => e[0]), ['store', 'write']);
});

test('migration: with a secure token already saved, stale plain copies are removed without a second store', async () => {
  const io = fakeIo({ local: cfgWith('STALE'), secure: 'GOOD' });
  const out = await loadTokenAndMigrate(io);
  assert.deepEqual(out, { token: 'GOOD', plainRemains: false, unreadable: false });
  assert.deepEqual(io.log.map((e) => e[0]), ['write']);
});

test('migration on later starts does nothing when there is no plain copy', async () => {
  const io = fakeIo({ local: cfgWith(), secure: 'GOOD' });
  assert.deepEqual(await loadTokenAndMigrate(io), { token: 'GOOD', plainRemains: false, unreadable: false });
  assert.deepEqual(io.log, []);
});

test('secret missing or unreadable (restored phone): blank token, no writes, no crash', async () => {
  const io = fakeIo({ local: cfgWith(), native: cfgWith(), secure: '' });
  assert.deepEqual(await loadTokenAndMigrate(io), { token: '', plainRemains: false, unreadable: false });
  assert.deepEqual(io.log, []);
  const cfg = withToken(cfgWith(), '');
  assert.deepEqual(missingSecrets(cfg, 'pw'), ['token']);
});

test('loadSyncToken: blank when the plugin is missing, rejects, or has nothing saved', async () => {
  noPlugins();
  assert.equal(await loadSyncToken(), '');
  globalThis.window = { Capacitor: { Plugins: { SyncSecret: { loadToken: async () => { throw new Error('Keystore busy'); } } } } };
  assert.equal(await loadSyncToken(), '');
  globalThis.window = { Capacitor: { Plugins: { SyncSecret: { loadToken: async () => ({}) } } } };
  assert.equal(await loadSyncToken(), '');
  globalThis.window = { Capacitor: { Plugins: { SyncSecret: { loadToken: async () => ({ token: FAKE }) } } } };
  assert.equal(await loadSyncToken(), FAKE);
});

test('storeSyncToken is true only when the plugin accepted it', async () => {
  noPlugins();
  assert.equal(await storeSyncToken(FAKE), false); // web: no secure storage, so not "saved"
  const calls = [];
  globalThis.window = { Capacitor: { Plugins: { SyncSecret: { storeToken: async (a) => { calls.push(a); } } } } };
  assert.equal(await storeSyncToken(FAKE), true);
  assert.deepEqual(calls, [{ token: FAKE }]);
  assert.equal(await storeSyncToken(''), false);
  globalThis.window = { Capacitor: { Plugins: { SyncSecret: { storeToken: async () => { throw new Error('no key'); } } } } };
  assert.equal(await storeSyncToken(FAKE), false);
});

test('clearSyncToken calls the plugin and reports failure', async () => {
  noPlugins();
  assert.equal(await clearSyncToken(), false);
  let cleared = 0;
  globalThis.window = { Capacitor: { Plugins: { SyncSecret: { clearToken: async () => { cleared++; } } } } };
  assert.equal(await clearSyncToken(), true);
  assert.equal(cleared, 1);
});

test('missingSecrets and its wording', () => {
  assert.deepEqual(missingSecrets({ provider: '' }, ''), ['password']);
  assert.deepEqual(missingSecrets(cfgWith(FAKE), 'pw'), []);
  assert.deepEqual(missingSecrets(cfgWith(), ''), ['token', 'password']);
  assert.equal(missingSecretsText(['password']), 'Enter your sync password in settings first.');
  assert.equal(missingSecretsText(['token']), 'Enter your GitHub token in settings first.');
  assert.match(missingSecretsText(['token', 'password']), /token and sync password/);
});

test('syncNow refuses to run without a token and never reaches the network', async () => {
  let fetched = 0;
  globalThis.fetch = async () => { fetched++; throw new Error('should not be called'); };
  await assert.rejects(
    () => syncNow({ data: { notes: {} }, password: 'pw', config: cfgWith() }),
    (e) => e instanceof SyncError && /token/i.test(e.message),
  );
  assert.equal(fetched, 0);
});

test('the manifest excludes the secret prefs from cloud backup and device transfer', () => {
  const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
  const manifest = read('../android/app/src/main/AndroidManifest.xml');
  assert.match(manifest, /android:dataExtractionRules="@xml\/data_extraction_rules"/);
  assert.match(manifest, /android:fullBackupContent="@xml\/backup_rules"/);
  const rules = read('../android/app/src/main/res/xml/data_extraction_rules.xml');
  const legacy = read('../android/app/src/main/res/xml/backup_rules.xml');
  for (const file of ['sync_secret.xml', 'sync_config.xml']) {
    const ex = `<exclude domain="sharedpref" path="${file}" />`;
    assert.equal(rules.split(ex).length, 3, `${file} excluded from both cloud-backup and device-transfer`);
    assert.ok(legacy.includes(ex), `${file} excluded in the pre-Android-12 rules`);
  }
});

// ---------- unreadable secure store ----------

test('readSyncToken tells an unreadable store from no token', async () => {
  noPlugins();
  assert.deepEqual(await readSyncToken(), { token: '', unreadable: false });
  globalThis.window = { Capacitor: { Plugins: { SyncSecret: { loadToken: async () => { throw new Error('Keystore busy'); } } } } };
  assert.deepEqual(await readSyncToken(), { token: '', unreadable: true });
  globalThis.window = { Capacitor: { Plugins: { SyncSecret: { loadToken: async () => ({}) } } } };
  assert.deepEqual(await readSyncToken(), { token: '', unreadable: false });
  globalThis.window = { Capacitor: { Plugins: { SyncSecret: { loadToken: async () => ({ token: FAKE }) } } } };
  assert.deepEqual(await readSyncToken(), { token: FAKE, unreadable: false });
});

test('migration: an unreadable secure store skips the migration and touches nothing', async () => {
  const io = fakeIo({ local: cfgWith('OLD_PLAIN'), native: cfgWith('OLD_PLAIN'), secure: 'GOOD', unreadable: true });
  const out = await loadTokenAndMigrate(io);
  assert.deepEqual(out, { token: '', plainRemains: true, unreadable: true });
  assert.deepEqual(io.log, []); // no store, no write
  assert.equal(io.secure, 'GOOD');
  // without a plain copy there is nothing to keep either
  const clean = fakeIo({ local: cfgWith(), unreadable: true });
  assert.deepEqual(await loadTokenAndMigrate(clean), { token: '', plainRemains: false, unreadable: true });
});

test('unreadable, then readable on the next start: the good secure token wins over the old plain copy', async () => {
  const s = stage({ local: cfgWith('OLD_PLAIN') });
  let secure = 'GOOD';
  let busy = true;
  const stores = [];
  globalThis.window.Capacitor.Plugins.SyncSecret = {
    loadToken: async () => { if (busy) throw new Error('Keystore busy'); return { token: secure }; },
    storeToken: async ({ token }) => { stores.push(token); secure = token; },
  };
  const first = await loadSyncTokenAtStartup();
  assert.deepEqual(first, { token: '', plainRemains: true, unreadable: true });
  assert.equal(secure, 'GOOD');
  assert.deepEqual(stores, []);
  assert.ok(s.store.get('reminders.sync').includes('OLD_PLAIN')); // the plain copy was not deleted either
  busy = false;
  const second = await loadSyncTokenAtStartup(); // what the next resume does
  assert.deepEqual(second, { token: 'GOOD', plainRemains: false, unreadable: false });
  assert.equal(secure, 'GOOD');
  assert.deepEqual(stores, []);
  assert.ok(!s.store.get('reminders.sync').includes('OLD_PLAIN'));
});

test('syncBlockedText: unreadable gets its own wording, never "enter it again"', () => {
  const ready = withToken(cfgWith(), FAKE);
  assert.equal(syncBlockedText({ provider: '' }, ''), ''); // sync off: nothing is blocked
  assert.equal(syncBlockedText(ready, 'pw'), '');
  assert.equal(syncBlockedText(cfgWith(), 'pw'), missingSecretsText(['token']));
  assert.equal(syncBlockedText(cfgWith(), 'pw', true), TOKEN_UNREADABLE_TEXT);
  assert.equal(syncBlockedText(cfgWith(), '', true), TOKEN_UNREADABLE_TEXT);
  assert.ok(!/enter|type/i.test(TOKEN_UNREADABLE_TEXT));
  assert.match(TOKEN_UNREADABLE_TEXT, /next time you open the app/);
  // a token typed meanwhile makes the unreadable flag irrelevant
  assert.equal(syncBlockedText(ready, 'pw', true), '');
  assert.equal(syncBlockedText(ready, '', true), missingSecretsText(['password']));
  // one of two secrets on a restored phone
  assert.equal(syncBlockedText(ready, ''), 'Enter your sync password in settings first.');
  assert.equal(syncBlockedText(cfgWith(), 'pw'), 'Enter your GitHub token in settings first.');
});

// ---------- Save / Sync now ----------

test('save: a token left plain by a failed startup migration is stored first, then the plain copy is removed', async () => {
  const io = fakeIo({ storeOk: true });
  const cfg = withToken(cfgWith(), FAKE); // the in-memory token from startup, field left empty
  const out = await saveSettingsAndToken({ cfg, typed: '', state: { plainRemains: true, unreadable: false }, io });
  assert.deepEqual(io.log.map((e) => e[0]), ['store', 'write']); // store first, write after
  assert.equal(io.log[0][1], FAKE);
  assert.ok(!JSON.stringify(io.log[1][1]).includes(FAKE)); // the saved settings carry no token
  assert.deepEqual(out, { stored: true, state: { plainRemains: false, unreadable: false } });
});

test('save: if the Keystore still refuses, the plain copy stays and the token is not lost', async () => {
  const io = fakeIo({ storeOk: false });
  const cfg = withToken(cfgWith(), FAKE);
  const out = await saveSettingsAndToken({ cfg, typed: '', state: { plainRemains: true, unreadable: false }, io });
  assert.deepEqual(io.log.map((e) => e[0]), ['store', 'keep']); // no stripped write
  assert.equal(io.log[1][1].github.token, FAKE);
  assert.deepEqual(out, { stored: false, state: { plainRemains: true, unreadable: false } });
});

test('save: a typed token replaces the one in memory and is stored before anything is written', async () => {
  const io = fakeIo();
  const cfg = withToken(cfgWith(), 'NEW_TYPED');
  const out = await saveSettingsAndToken({ cfg, typed: 'NEW_TYPED', state: { plainRemains: true, unreadable: false }, io });
  assert.deepEqual(io.log.map((e) => e[0]), ['store', 'write']);
  assert.equal(io.log[0][1], 'NEW_TYPED');
  assert.equal(out.state.plainRemains, false);
});

test('save: an empty field keeps the saved token: nothing is stored and nothing in the Keystore changes', async () => {
  const io = fakeIo({ secure: 'GOOD' });
  const cfg = withToken(cfgWith(), 'GOOD');
  const out = await saveSettingsAndToken({ cfg, typed: '', state: { plainRemains: false, unreadable: false }, io });
  assert.deepEqual(io.log.map((e) => e[0]), ['write']);
  assert.equal(io.secure, 'GOOD');
  assert.deepEqual(out, { stored: null, state: { plainRemains: false, unreadable: false } });
  assert.ok(!JSON.stringify(io.log[0][1]).includes('GOOD'));
});

test('save: a typed token that cannot be stored is reported and the settings are still saved without it', async () => {
  const io = fakeIo({ storeOk: false });
  const out = await saveSettingsAndToken({ cfg: withToken(cfgWith(), FAKE), typed: FAKE, state: { plainRemains: false, unreadable: false }, io });
  assert.deepEqual(io.log.map((e) => e[0]), ['store', 'write']);
  assert.ok(!JSON.stringify(io.log[1][1]).includes(FAKE));
  assert.equal(out.stored, false);
});

test('save while the secure store is unreadable: an old plain copy is kept, a typed token fixes the state', async () => {
  const blind = fakeIo({ unreadable: true });
  const kept = await saveSettingsAndToken({ cfg: cfgWith(), typed: '', state: { plainRemains: true, unreadable: true }, io: blind });
  assert.deepEqual(blind.log.map((e) => e[0]), ['keep']); // nothing stored, nothing deleted
  assert.deepEqual(kept, { stored: null, state: { plainRemains: true, unreadable: true } });
  // no plain copy: nothing to protect, the settings are written normally
  const bare = fakeIo({ unreadable: true });
  const plain = await saveSettingsAndToken({ cfg: cfgWith(), typed: '', state: { plainRemains: false, unreadable: true }, io: bare });
  assert.deepEqual(bare.log.map((e) => e[0]), ['write']);
  assert.deepEqual(plain.state, { plainRemains: false, unreadable: true });
  // typing a token while it is unreadable: stored and read back, so the secure store works again
  const io = fakeIo();
  const ok = await saveSettingsAndToken({ cfg: withToken(cfgWith(), 'TYPED'), typed: 'TYPED', state: { plainRemains: false, unreadable: true }, io });
  assert.deepEqual(ok, { stored: true, state: { plainRemains: false, unreadable: false } });
});

test('save, end to end with stub plugins: failed startup migration, Save with an empty field, restart', async () => {
  const s = stage({ local: cfgWith(FAKE), native: cfgWith(FAKE) });
  let secure = '';
  let refuse = true;
  globalThis.window.Capacitor.Plugins.SyncSecret = {
    loadToken: async () => ({ token: secure }),
    storeToken: async ({ token }) => { if (refuse) throw new Error('Keystore refused'); secure = token; },
    clearToken: async () => { secure = ''; },
  };
  // start 1: the Keystore refuses, the plain copy stays, the token still works in memory
  const start1 = await loadSyncTokenAtStartup();
  assert.deepEqual(start1, { token: FAKE, plainRemains: true, unreadable: false });
  let state = { plainRemains: start1.plainRemains, unreadable: start1.unreadable };
  const cfg = withToken(loadSyncConfig(), start1.token);
  // Save with an empty field while the Keystore still refuses: the plain copy must survive
  let res = await saveSettingsWithToken({ cfg, typed: '', state });
  state = res.state;
  assert.equal(res.stored, false);
  assert.equal(state.plainRemains, true);
  assert.ok(s.store.get('reminders.sync').includes(FAKE), 'plain copy kept');
  assert.equal(tokenOf(JSON.parse(s.store.get('reminders.sync'))), FAKE);
  assert.ok(!(s.native.json || '').includes(FAKE), 'the native copy never holds a token');
  // the Keystore recovers: Save with an empty field now stores the token and removes the plain copy
  refuse = false;
  res = await saveSettingsWithToken({ cfg, typed: '', state });
  state = res.state;
  assert.equal(res.stored, true);
  assert.equal(state.plainRemains, false);
  assert.equal(secure, FAKE);
  assert.ok(!s.store.get('reminders.sync').includes(FAKE));
  // restart: the token comes back from the Keystore
  const start2 = await loadSyncTokenAtStartup();
  assert.deepEqual(start2, { token: FAKE, plainRemains: false, unreadable: false });
});

test('save: a failed secure write leaves the typed token only in memory and the saved settings token-free', async () => {
  const s = stage();
  globalThis.window.Capacitor.Plugins.SyncSecret = { storeToken: async () => { throw new Error('no'); }, loadToken: async () => ({}) };
  const res = await saveSettingsWithToken({ cfg: withToken(cfgWith(), FAKE), typed: FAKE, state: { plainRemains: false, unreadable: false } });
  assert.equal(res.stored, false);
  assert.ok(!s.store.get('reminders.sync').includes(FAKE));
  assert.ok(!s.native.json.includes(FAKE));
});

// ---------- Forget saved token ----------

test('forget: removes the secure copy and every plain copy', async () => {
  const io = fakeIo({ secure: 'GOOD' });
  const out = await forgetSavedToken({ cfg: withToken(cfgWith(), 'GOOD'), state: { plainRemains: true, unreadable: true }, io });
  assert.deepEqual(io.log.map((e) => e[0]), ['clear', 'write']);
  assert.ok(!JSON.stringify(io.log[1][1]).includes('GOOD'));
  assert.equal(io.secure, '');
  assert.deepEqual(out, { cleared: true, written: true, state: { plainRemains: false, unreadable: false } });
});

test('forget: a failed removal is reported and the unreadable flag stays', async () => {
  const io = fakeIo({ secure: 'GOOD', clearOk: false });
  const out = await forgetSavedToken({ cfg: cfgWith(), state: { plainRemains: false, unreadable: true }, io });
  assert.equal(out.cleared, false);
  assert.equal(out.state.unreadable, true);
  const bad = fakeIo({ writeOk: false });
  const out2 = await forgetSavedToken({ cfg: cfgWith(), state: { plainRemains: true, unreadable: false }, io: bad });
  assert.equal(out2.written, false);
  assert.equal(out2.state.plainRemains, true); // the plain copy may still be there
});

test('forget, end to end with stub plugins: the Keystore copy and the plain copy are both gone', async () => {
  const s = stage({ local: cfgWith(FAKE) });
  let secure = FAKE;
  globalThis.window.Capacitor.Plugins.SyncSecret = {
    loadToken: async () => ({ token: secure }),
    clearToken: async () => { secure = ''; },
  };
  const res = await forgetToken({ cfg: withToken(cfgWith(), FAKE), state: { plainRemains: true, unreadable: false } });
  assert.equal(res.cleared, true);
  assert.equal(res.written, true);
  assert.equal(secure, '');
  assert.ok(!s.store.get('reminders.sync').includes(FAKE));
  // without secure storage (web) there is nothing to clear, which counts as cleared
  stage({ local: cfgWith(FAKE) });
  noPlugins();
  assert.equal((await forgetToken({ cfg: cfgWith(), state: {} })).cleared, true);
});

test('the Java plugins write with commit() and the loader never creates a key', () => {
  const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
  const secret = read('../android/app/src/main/java/com/shehan/reminders/SyncSecretPlugin.java');
  const store = read('../android/app/src/main/java/com/shehan/reminders/SyncStorePlugin.java');
  assert.ok(!/\.apply\(\)/.test(secret) && !/\.apply\(\)/.test(store), 'no apply(): the caller must know the write succeeded');
  assert.match(secret, /\.commit\(\)/);
  assert.match(store, /\.commit\(\)/);
  assert.match(secret, /keystoreKey\(slot\[0\], true\)/); // only saving may create a key
  assert.match(secret, /keystoreKey\(slot\[0\], false\)/); // loading never does
  // the password slot keeps the names used by 1.1.16
  assert.match(secret, /\{"reminders_sync_password", "ciphertext", "iv"\}/);
});

test('capacitor.config.json turns plugin logging off, so secrets are never logged', () => {
  const cfg = JSON.parse(readFileSync(fileURLToPath(new URL('../capacitor.config.json', import.meta.url)), 'utf8'));
  assert.equal(cfg.loggingBehavior, 'none');
  assert.equal(cfg.android?.loggingBehavior, undefined); // an Android override would beat the global setting
});
