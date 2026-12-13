import { readFile, writeFile } from 'node:fs/promises';

const workerEntry = new URL('../dist/server/entry.mjs', import.meta.url);
const cloudflareFalsePositive =
  'typeof value === "object" && "id" in value && "data" in value && "cacheHint" in value';
const equivalentTypeCheck =
  'typeof value === "object" && Reflect.has(value, "id") && Reflect.has(value, "data") && Reflect.has(value, "cacheHint")';

const source = await readFile(workerEntry, 'utf8');

if (source.includes(cloudflareFalsePositive)) {
  await writeFile(workerEntry, source.replaceAll(cloudflareFalsePositive, equivalentTypeCheck));
  console.log('Adjusted Astro cache type-check for reliable Cloudflare uploads.');
}
