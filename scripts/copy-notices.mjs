import { copyFileSync } from 'node:fs';

// Each standalone build carries the source notices.
let output = 'dist';
if (process.argv[2]) {
  output = process.argv[2];
}
for (const name of ['LICENSE', 'CREDITS.md']) {
  copyFileSync(new URL(`../${name}`, import.meta.url), new URL(`../${output}/${name}`, import.meta.url));
}
