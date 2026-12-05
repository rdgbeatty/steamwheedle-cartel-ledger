import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { siteAssets } from '../src/site-assets.mjs';

const [directory, ...extra] = process.argv.slice(2);
if (!directory || extra.length) throw Error('Usage: node tools/build-pages.mjs <artifact-directory>');

const output = resolve(directory);
const source = new URL('../', import.meta.url);
for (const file of siteAssets) {
  const destination = join(output, file);
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(new URL(file, source), destination);
}
await copyFile(new URL('public/index.html', source), join(output, 'index.html'));
await writeFile(join(output, '.nojekyll'), '');
