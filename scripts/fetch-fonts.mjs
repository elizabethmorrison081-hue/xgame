// Downloads the self-hosted icon font into src/fonts: Material Symbols Outlined (the weight + fill
// variant the Stitch pages use), cut down to the icons in src/components/icon-names.ts.
// Run `npm run fonts` after adding an icon name.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'src', 'fonts');
// Google Fonts picks the file format from the User-Agent; a current Chrome gets woff2.
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

async function download(cssUrl, fileName) {
  const cssRes = await fetch(cssUrl, { headers: { 'User-Agent': UA } });
  if (!cssRes.ok) throw new Error(`${cssRes.status} for ${cssUrl}`);
  const css = await cssRes.text();
  const urls = [...css.matchAll(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/g)].map((m) => m[1]);
  if (urls.length !== 1) throw new Error(`Expected one font file in ${cssUrl}, found ${urls.length}`);
  const fontRes = await fetch(urls[0], { headers: { 'User-Agent': UA } });
  if (!fontRes.ok) throw new Error(`${fontRes.status} for ${urls[0]}`);
  const bytes = Buffer.from(await fontRes.arrayBuffer());
  await fs.writeFile(path.join(outDir, fileName), bytes);
  console.log(`${fileName}: ${(bytes.length / 1024).toFixed(1)} KB`);
}

const source = await fs.readFile(path.join(root, 'src', 'components', 'icon-names.ts'), 'utf8');
const list = source.slice(source.indexOf('['), source.lastIndexOf(']'));
// Google requires the names in alphabetical order.
const icons = [...list.matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]).sort();
if (icons.length === 0) throw new Error('No icon names found');

await fs.mkdir(outDir, { recursive: true });
await download(
  `https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:wght,FILL@100..700,0..1&icon_names=${icons.join(',')}`,
  'material-symbols-outlined.woff2',
);
console.log(`Icon font covers ${icons.length} icons.`);
