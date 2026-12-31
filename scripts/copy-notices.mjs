import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';

// Each standalone build carries the source notices.
let output = 'dist';
if (process.argv[2]) {
  output = process.argv[2];
}
const source = new URL('../', import.meta.url);
const build = new URL(`${output}/`, source);
const notice = 'CascadiaMono-OFL.txt';
const fontLicence = `src/fonts/${notice}`;
copyFileSync(new URL('LICENSE', source), new URL('LICENSE', build));
copyFileSync(new URL(fontLicence, source), new URL(notice, build));
// The ZIP keeps both licences beside the credits at its root.
const credits = readFileSync(new URL('CREDITS.md', source), 'utf8');
writeFileSync(new URL('CREDITS.md', build), credits.replace(`](${fontLicence})`, `](${notice})`));
