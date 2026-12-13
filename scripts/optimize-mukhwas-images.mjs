import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const root = process.cwd();
const galleryDir = path.join(root, 'public/products/sugar-balance-mukhwas');
const descriptionDir = path.join(root, 'public/desc/sugar-balance-mukhwas');
const outputDir = path.join(root, 'output/sugar-balance-mukhwas-assets');

await fs.mkdir(outputDir, { recursive: true });

const groups = [
  {
    name: 'gallery',
    dir: galleryDir,
    files: Array.from({ length: 7 }, (_, index) => `gallery-${String(index + 1).padStart(2, '0')}.png`),
    maxWidth: 1100,
    quality: 80,
  },
  {
    name: 'description',
    dir: descriptionDir,
    files: Array.from({ length: 5 }, (_, index) => `description-${String(index + 1).padStart(2, '0')}.png`),
    maxWidth: 1400,
    quality: 80,
  },
];

for (const group of groups) {
  for (const file of group.files) {
    const input = path.join(group.dir, file);
    const output = path.join(group.dir, file.replace(/\.png$/i, '.webp'));
    await sharp(input)
      .resize({ width: group.maxWidth, withoutEnlargement: true })
      .webp({ quality: group.quality, effort: 6, smartSubsample: true })
      .toFile(output);
  }
}

async function createContactSheet(group, columns, tileWidth, tileHeight) {
  const gutter = 20;
  const labelHeight = 46;
  const rows = Math.ceil(group.files.length / columns);
  const width = columns * tileWidth + (columns + 1) * gutter;
  const height = rows * (tileHeight + labelHeight) + (rows + 1) * gutter;
  const composites = [];

  for (const [index, file] of group.files.entries()) {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const left = gutter + column * tileWidth;
    const top = gutter + row * (tileHeight + labelHeight);
    const image = await sharp(path.join(group.dir, file))
      .resize({ width: tileWidth, height: tileHeight, fit: 'contain', background: '#f4efe2' })
      .png()
      .toBuffer();
    const label = Buffer.from(`
      <svg width="${tileWidth}" height="${labelHeight}" xmlns="http://www.w3.org/2000/svg">
        <rect width="100%" height="100%" fill="#243d1e"/>
        <text x="50%" y="30" text-anchor="middle" font-family="Arial, sans-serif" font-size="21" font-weight="700" fill="#fffdf6">${file}</text>
      </svg>
    `);
    composites.push({ input: image, left, top });
    composites.push({ input: label, left, top: top + tileHeight });
  }

  await sharp({ create: { width, height, channels: 3, background: '#d8cfb8' } })
    .composite(composites)
    .jpeg({ quality: 86, mozjpeg: true })
    .toFile(path.join(outputDir, `${group.name}-contact-sheet.jpg`));
}

await createContactSheet(groups[0], 4, 280, 280);
await createContactSheet(groups[1], 2, 560, 373);

console.log('Optimized 12 images and generated two contact sheets.');
