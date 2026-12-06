// Deterministic Windows ICO and web icon from the editable SVG source.
import sharp from 'sharp';
import fs from 'node:fs/promises';
const source = new URL('../build/icon-source.svg', import.meta.url);
const preview = process.argv.includes('--preview');
const sizes = [16, 24, 32, 48, 64, 128, 256];
const images = await Promise.all(sizes.map(size => sharp(source.pathname.replace(/^\/(?=[A-Za-z]:)/, '')).resize(size, size).png().toBuffer()));
if (preview) {
  const tiles = await Promise.all(images.map(async (input, i) => ({
    input: await sharp(input).resize(sizes[i] < 64 ? sizes[i] * 4 : sizes[i], sizes[i] < 64 ? sizes[i] * 4 : sizes[i], { kernel: 'nearest' }).toBuffer(),
    left: i * 280 + 12, top: 30,
  })));
  await sharp({ create: { width: 1960, height: 316, channels: 4, background: '#e7e7e7' } }).composite(tiles).png().toFile(new URL('../build/icon-preview.png', import.meta.url).pathname.replace(/^\/(?=[A-Za-z]:)/, ''));
} else {
  const header = Buffer.alloc(6 + sizes.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  images.forEach((image, i) => {
    const entry = 6 + i * 16;
    header[entry] = header[entry + 1] = sizes[i] === 256 ? 0 : sizes[i];
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(image.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += image.length;
  });
  await fs.writeFile(new URL('../public/favicon.svg', import.meta.url), await fs.readFile(source));
  await fs.writeFile(new URL('../build/icon.ico', import.meta.url), Buffer.concat([header, ...images]));
  await fs.writeFile(new URL('../build/icon.png', import.meta.url), await sharp(await fs.readFile(source)).resize(512, 512).png().toBuffer());
}
console.log(preview ? 'Icon size preview rendered' : 'Windows ICO and PNG built');
