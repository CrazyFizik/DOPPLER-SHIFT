// Packs dist/ into release/doppler-shift.zip with index.html at the zip root (itch.io HTML upload).
import { readdirSync, readFileSync, statSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { zipSync } from 'fflate';

const root = process.cwd();
const dist = join(root, 'dist');
const outDir = join(root, 'release');
const outFile = join(outDir, 'doppler-shift.zip');

if (!existsSync(join(dist, 'index.html'))) {
  console.error('dist/index.html not found - run "npm run build" first.');
  process.exit(1);
}

function walk(dir, files) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, files);
    else files[relative(dist, full).split(sep).join('/')] = new Uint8Array(readFileSync(full));
  }
  return files;
}

const files = walk(dist, {});
const zip = zipSync(files, { level: 9 });
mkdirSync(outDir, { recursive: true });
writeFileSync(outFile, zip);
console.log(`${Object.keys(files).length} files -> release/doppler-shift.zip (${(zip.length / 1024).toFixed(1)} KiB)`);
