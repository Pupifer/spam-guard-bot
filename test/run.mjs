// Runs the tests against a stand-in `sdk` (no Telegram, no network).
// Usage: npm test
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dest = path.join(root, 'node_modules', 'sdk');
fs.rmSync(dest, { recursive: true, force: true });
fs.mkdirSync(dest, { recursive: true });
for (const f of fs.readdirSync(path.join(root, 'test', 'mock-sdk'))) {
  fs.copyFileSync(path.join(root, 'test', 'mock-sdk', f), path.join(dest, f));
}
await import('./bot.test.mjs');
