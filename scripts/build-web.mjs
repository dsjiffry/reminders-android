// Copies the web app into www/ so Capacitor can package it.
import { cp, rm, mkdir } from 'node:fs/promises';

const out = 'www';
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp('index.html', `${out}/index.html`);
await cp('css', `${out}/css`, { recursive: true });
await cp('js', `${out}/js`, { recursive: true });
console.log(`Web app copied to ${out}/`);
