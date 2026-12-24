// node scripts/set-version.mjs 1.3.0  -  מעדכן את מספר הגרסה בכל הפלטפורמות
import { readFileSync, writeFileSync } from 'node:fs';

const v = process.argv[2];
if (!/^\d+\.\d{1,2}\.\d{1,2}$/.test(v || '')) throw new Error('usage: node scripts/set-version.mjs 1.3.0');
const [a, b, c] = v.split('.').map(Number);
const root = new URL('../', import.meta.url);
const edit = (file, pattern, text) => {
  const url = new URL(file, root);
  const old = readFileSync(url, 'utf8');
  if (!pattern.test(old)) throw new Error(`no version in ${file}`);
  writeFileSync(url, old.replace(pattern, text));
};
edit('package.json', /"version": "[^"]+"/, `"version": "${v}"`);
edit('mobile/package.json', /"version": "[^"]+"/, `"version": "${v}"`);
edit('mobile/package-lock.json', /"version": "[^"]+"/, `"version": "${v}"`);
edit('mobile/package-lock.json', /("": \{\s+"name": "signalmap-pro-mobile",\s+"version": )"[^"]+"/, `$1"${v}"`);
edit('mobile/android/app/build.gradle', /versionCode \d+/, `versionCode ${a * 10000 + b * 100 + c}`);
edit('mobile/android/app/build.gradle', /versionName "[^"]+"/, `versionName "${v}"`);
edit('desktop/signalmap/__init__.py', /__version__ = "[^"]+"/, `__version__ = "${v}"`);
edit('desktop/installer.iss', /#define AppVersion "[^"]+"/, `#define AppVersion "${v}"`);
edit('web/service-worker.js', /signalmap-v[\d.]+/, `signalmap-v${v}`);
console.log(v);
