// node scripts/make-manifest.mjs <folder>  -  יוצר update.json, שממנו האפליקציות לומדות על גרסה חדשה
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const folder = process.argv[2];
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
const [a, b, c] = version.split('.').map(Number);
const base = `https://github.com/yakov-ashgar27/signalmap-pro/releases/download/v${version}/`;
const asset = (name) => {
  const data = readFileSync(join(folder, name));
  return { url: base + name, size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
};
writeFileSync(join(folder, 'update.json'), JSON.stringify({ version, versionCode: a * 10000 + b * 100 + c, android: asset('SignalMapPro.apk'), windows: asset('SignalMapPro-Setup.exe') }, null, 2));
