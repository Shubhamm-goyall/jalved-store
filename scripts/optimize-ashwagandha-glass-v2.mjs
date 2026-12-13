import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const root = process.cwd();
const galleryDir = path.join(root, 'public/products/ashwagandha-vitality-glass-v2');
const descriptionDir = path.join(root, 'public/desc/ashwagandha-vitality-glass-v2');
const outputDir = path.join(root, 'output/ashwagandha-vitality-glass-v2');

await fs.mkdir(outputDir, { recursive: true });

const groups = [
  {
    name: 'gallery',
    dir: galleryDir,
    files: Array.from({ length: 7 }, (_, index) => `gallery-${String(index + 1).padStart(2, '0')}.png`),
    maxWidth: 1100,
    quality: 82,
  },
  {
    name: 'description',
    dir: descriptionDir,
    files: Array.from({ length: 5 }, (_, index) => `description-${String(index + 1).padStart(2, '0')}.png`),
    maxWidth: 1400,
    quality: 82,
  },
];

for (const group of groups) {
  for (const file of group.files) {
    await sharp(path.join(group.dir, file))
      .resize({ width: group.maxWidth, withoutEnlargement: true })
      .webp({ quality: group.quality, effort: 6, smartSubsample: true })
      .toFile(path.join(group.dir, file.replace(/\.png$/i, '.webp')));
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
        <rect width="100%" height="100%" fill="#3f2b1d"/>
        <text x="50%" y="30" text-anchor="middle" font-family="Arial, sans-serif" font-size="21" font-weight="700" fill="#fffdf6">${file}</text>
      </svg>
    `);
    composites.push({ input: image, left, top });
    composites.push({ input: label, left, top: top + tileHeight });
  }

  await sharp({ create: { width, height, channels: 3, background: '#d8cfb8' } })
    .composite(composites)
    .jpeg({ quality: 88, mozjpeg: true })
    .toFile(path.join(outputDir, `${group.name}-contact-sheet.jpg`));
}

await createContactSheet(groups[0], 4, 280, 280);
await createContactSheet(groups[1], 2, 560, 373);

const manifest = {
  product: 'Ashwagandha Vitality Glass',
  version: 2,
  createdAt: new Date().toISOString(),
  productReference: '/products/sugar-balance-vijaysaar-wood-glass-0.jpg',
  gallery: groups[0].files.map((file) => `/products/ashwagandha-vitality-glass-v2/${file.replace(/\.png$/i, '.webp')}`),
  description: groups[1].files.map((file) => `/desc/ashwagandha-vitality-glass-v2/${file.replace(/\.png$/i, '.webp')}`),
};

await fs.writeFile(path.join(outputDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

console.log('Optimized 12 Ashwagandha Glass v2 images and generated contact sheets.');
