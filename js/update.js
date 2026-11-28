// In-app updates: look for a newer GitHub release, download its APK, open the installer.
// Only runs inside the Android app. The release must be published as a GitHub release
// with an .apk file attached, and tagged like v1.2.0.

export const UPDATE_REPO = 'dsjiffry/reminders-android';
const LAST_CHECK_KEY = 'reminders.updateCheckedAt';
const DAY_MS = 86400000;

const Cap = globalThis.window?.Capacitor;
export const canUpdate = () => !!Cap?.isNativePlatform?.() && !!Cap?.Plugins?.AppUpdate;
const plugin = () => Cap.Plugins.AppUpdate;

// "v1.2.3" or "1.2.3" -> [1, 2, 3]. Returns null if it is not a plain version.
export function parseVersion(text) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(text || '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function isNewer(latest, current) {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

export async function currentVersion() {
  const { version } = await plugin().getVersion();
  return version;
}

// Ask GitHub for the newest release. Resolves to { version, url, notes } if one is newer, else null.
export async function checkForUpdate() {
  const current = await currentVersion();
  const res = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json' },
  });
  if (res.status === 404) return null; // no releases published yet
  if (!res.ok) throw new Error(`GitHub answered ${res.status}. Try again later.`);
  const rel = await res.json();
  localStorage.setItem(LAST_CHECK_KEY, String(Date.now()));

  const apk = (rel.assets || []).find((a) => a.name.toLowerCase().endsWith('.apk'));
  if (!isNewer(rel.tag_name, current) || !apk) return null;
  return {
    current,
    version: rel.tag_name.replace(/^v/, ''),
    url: apk.browser_download_url,
    notes: rel.body || '',
  };
}

// True when the last check was more than a day ago (used for the quiet startup check).
export function checkIsDue() {
  const last = Number(localStorage.getItem(LAST_CHECK_KEY) || 0);
  return Date.now() - last > DAY_MS;
}

// Download the APK, reporting progress (0-100) through onProgress.
export async function downloadUpdate(url, onProgress) {
  const sub = await plugin().addListener('downloadProgress', (e) => onProgress?.(e.percent));
  try {
    return await plugin().download({ url });
  } finally {
    sub.remove();
  }
}

// Open the system installer. Returns { needsPermission: true } if the user first has to
// allow installs from this app; the caller should then ask them to tap Install again.
export async function installUpdate() {
  return plugin().install();
}
