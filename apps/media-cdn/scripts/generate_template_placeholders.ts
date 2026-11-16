/**
 * Generates honest, clearly labelled placeholder images for every
 * https://cdn.yourwei.store/templates/... URL referenced by the starter
 * templates (packages/site-builder/src/templates.ts), into
 * apps/media-cdn/static/templates/. The CDN serves them at /templates/.
 *
 * The files are PNGs even where the template URL ends in .jpg: the CDN sets
 * Content-Type from the bytes, so browsers render them correctly. They say
 * "REPLACE THIS IMAGE" on purpose; they are not product photos.
 *
 * Usage: bun apps/media-cdn/scripts/generate_template_placeholders.ts [--check]
 *   --check  exit 1 if any referenced placeholder is missing (no writes)
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderPlaceholderPng } from '../src/png_encoder.js';

const here = dirname(fileURLToPath(import.meta.url));
const templatesTs = join(here, '../../../packages/site-builder/src/templates.ts');
const outDir = join(here, '../static/templates');

const src = readFileSync(templatesTs, 'utf8');
const base = /const CDN = '([^']+)'/.exec(src)?.[1] ?? 'https://cdn.yourwei.store/templates';
const paths = new Set<string>();
for (const m of src.matchAll(/\$\{CDN\}\/([A-Za-z0-9_./-]+)/g)) paths.add(m[1]!);
const prefix = 'https://cdn.yourwei.store/templates/';
for (const m of src.matchAll(/https:\/\/cdn\.yourwei\.store\/templates\/([A-Za-z0-9_./-]+)/g)) paths.add(m[1]!);
if (!base.startsWith(prefix.slice(0, -1))) console.warn(`templates.ts CDN base is ${base}; expected ${prefix}`);

const check = process.argv.includes('--check');
const missing: string[] = [];
for (const rel of [...paths].sort()) {
  if (rel.includes('..')) throw new Error(`refusing suspicious path ${rel}`);
  const file = join(outDir, ...rel.split('/'));
  if (check) {
    if (!existsSync(file)) missing.push(rel);
    continue;
  }
  const name = rel.split('/').pop()!.replace(/\.[a-z0-9]+$/i, '');
  const template = rel.split('/')[0]!.replace(/_/g, ' ');
  const [w, h] = name === 'hero' ? [1600, 900] : rel.includes('/') && /mug|bowl|napkins|board|tote|sweater|carafe|brushes|print|guide/.test(name) ? [800, 800] : [1200, 800];
  const png = renderPlaceholderPng(w, h, ['PLACEHOLDER', 'REPLACE THIS IMAGE', `${template} / ${name}`]);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, png);
  console.log(`wrote ${rel} (${w}x${h}, ${png.length} bytes)`);
}
if (check) {
  if (missing.length) {
    console.error(`missing placeholders: ${missing.join(', ')}`);
    process.exit(1);
  }
  console.log(`all ${paths.size} template placeholders present`);
}
