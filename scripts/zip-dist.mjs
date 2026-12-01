// Packs dist/ into release/doppler-shift-<version>.zip (the version from package.json) with
// index.html at the zip root (itch.io HTML upload). Earlier releases stay beside it.
import { readdirSync, readFileSync, statSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { zipSync } from 'fflate';

const root = process.cwd();
const dist = join(root, 'dist');
const outDir = join(root, 'release');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const name = `doppler-shift-${version}.zip`;
const outFile = join(outDir, name);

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
console.log(`${Object.keys(files).length} files -> release/${name} (${(zip.length / 1024).toFixed(1)} KiB)`);
