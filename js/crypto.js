// End-to-end encryption for sync files.
// Password -> PBKDF2-SHA256 (600k iterations, random salt) -> AES-256-GCM.
// The key is derived from the password for each use and never written anywhere by this file. (The app may keep
// the password itself on the phone, encrypted by the Android Keystore: see sync.js.) A wrong password fails the GCM auth check.

const enc = new TextEncoder();
const dec = new TextDecoder();
export const ITERATIONS = 600000;
export const FORMAT = 'reminders-sync';
// A sync file comes from a repo anyone with write access could change, so its settings are checked before use:
// too few iterations weakens the key, too many freezes the phone, and a huge file is not a reminders file.
export const MIN_ITERATIONS = 100000;
export const MAX_ITERATIONS = 2000000;
export const MAX_SYNC_BYTES = 50 * 1024 * 1024;

function toB64(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromB64(b64) {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

export const textToB64 = (text) => toB64(enc.encode(text));
export const b64ToText = (b64) => dec.decode(fromB64(b64));

async function deriveKey(password, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptJson(obj, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, ITERATIONS);
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
  return JSON.stringify({
    format: FORMAT,
    version: 1,
    kdf: 'PBKDF2-SHA256',
    iterations: ITERATIONS,
    cipher: 'AES-256-GCM',
    salt: toB64(salt),
    iv: toB64(iv),
    data: toB64(new Uint8Array(cipher)),
  }, null, 2);
}

export async function decryptJson(text, password) {
  if (typeof text !== 'string' || text.length > MAX_SYNC_BYTES) throw new Error('This is not a reminders sync file.');
  let env;
  try {
    env = JSON.parse(text);
  } catch {
    throw new Error('This is not a reminders sync file.');
  }
  if (!env || typeof env !== 'object' || env.format !== FORMAT) throw new Error('This is not a reminders sync file.');
  if (!Number.isInteger(env.iterations) || env.iterations < MIN_ITERATIONS || env.iterations > MAX_ITERATIONS) {
    throw new Error('The sync file has unsafe encryption settings, so it was not opened.');
  }
  if (typeof env.salt !== 'string' || typeof env.iv !== 'string' || typeof env.data !== 'string') {
    throw new Error('This is not a reminders sync file.');
  }
  const key = await deriveKey(password, fromB64(env.salt), env.iterations);
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(env.iv) }, key, fromB64(env.data));
    return JSON.parse(dec.decode(plain));
  } catch {
    throw new Error('Wrong sync password, or the sync file is damaged.');
  }
}
