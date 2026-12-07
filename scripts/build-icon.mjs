// Deterministic Windows ICO and web icon from the editable SVG source.
//
// 1.0.0.1：小尺寸（16/24/32）改用简化版画稿 build/icon-source-small.svg。
// 主图标是「两张叠放的照片」，在 16 像素下会糊成一团灰绿；小尺寸换成
// 单张放大照片、只留白边 + 落日 + 深水面三块色，任务栏里才认得出是照片。
import sharp from 'sharp';
import fs from 'node:fs/promises';

const root = new URL('..', import.meta.url);
const full = new URL('build/icon-source.svg', root).pathname.replace(/^\/(?=[A-Za-z]:)/, '');
const small = new URL('build/icon-source-small.svg', root).pathname.replace(/^\/(?=[A-Za-z]:)/, '');
const iconPath = (name) =>
  new URL(`build/${name}`, root).pathname.replace(/^\/(?=[A-Za-z]:)/, '');

const preview = process.argv.includes('--preview');
const sizes = [16, 24, 32, 48, 64, 128, 256];
const SMALL_MAX = 32;

const images = await Promise.all(
  sizes.map((size) =>
    sharp(size <= SMALL_MAX ? small : full).resize(size, size).png().toBuffer(),
  ),
);

if (preview) {
  const tiles = await Promise.all(
    images.map(async (input, i) => ({
      input: await sharp(input)
        .resize(
          sizes[i] < 64 ? sizes[i] * 4 : sizes[i],
          sizes[i] < 64 ? sizes[i] * 4 : sizes[i],
          { kernel: 'nearest' },
        )
        .toBuffer(),
      left: i * 280 + 12,
      top: 30,
    })),
  );
  await sharp({ create: { width: 1960, height: 316, channels: 4, background: '#e7e7e7' } })
    .composite(tiles)
    .png()
    .toFile(iconPath('icon-preview.png'));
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
  await fs.writeFile(iconPath('../public/favicon.svg'), await fs.readFile(full));
  await fs.writeFile(iconPath('icon.ico'), Buffer.concat([header, ...images]));
  await fs.writeFile(
    iconPath('icon.png'),
    await sharp(await fs.readFile(full)).resize(512, 512).png().toBuffer(),
  );
}
console.log(preview ? 'Icon size preview rendered' : 'Windows ICO and PNG built');
