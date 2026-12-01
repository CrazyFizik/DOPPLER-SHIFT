// Packs dist/ into release/doppler-shift-<major>.<minor>.<build>.zip with index.html at the zip
// root (itch.io HTML upload). Earlier releases stay beside it.
//   major.minor  set by hand in package.json (its patch number is not used);
//   build        the commit count of the repository the zip is built in (releases come from the
//                public clone), so every commit raises it by one. Uncommitted changes add -dirty:
//                such a zip is not a numbered build.
import { readdirSync, readFileSync, statSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { execSync } from 'node:child_process';
import { zipSync } from 'fflate';

const root = process.cwd();
const dist = join(root, 'dist');
const outDir = join(root, 'release');
const [major, minor] = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version.split('.');
const git = (command) => execSync(`git ${command}`, { cwd: root, encoding: 'utf8' }).trim();
let build = 'nogit';
try {
  build = git('rev-list --count HEAD') + (git('status --porcelain -- .') ? '-dirty' : '');
} catch {
  // Not a git checkout (a downloaded source archive): the zip says so instead of a number.
}
const version = `${major}.${minor}.${build}`;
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
