const fs = require('node:fs');
const path = require('node:path');
const { Resvg } = require('@resvg/resvg-js');

// 使用原版 m 字标，小尺寸使用加粗的书脊和衬线。 / Use the original m with the stronger spine and serifs at small sizes.
const master = micro => fs.readFileSync(path.join(__dirname, 'design', 'MulaNotes_Brand_Kit',
  micro ? 'mulanotes-icon-dark-micro.svg' : 'mulanotes-icon-dark.svg'));
const regular = master(false), small = master(true);
function render(size) {
  const svg = size <= 32 ? small : regular;
  return new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
}

const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const images = sizes.map(render);
const header = Buffer.alloc(6 + sizes.length * 16);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(images.length, 4);
let offset = header.length;
images.forEach((png, i) => {
  const entry = 6 + i * 16;
  header[entry] = header[entry + 1] = sizes[i] % 256;
  header.writeUInt16LE(1, entry + 4);
  header.writeUInt16LE(32, entry + 6);
  header.writeUInt32LE(png.length, entry + 8);
  header.writeUInt32LE(offset, entry + 12);
  offset += png.length;
});
const save = (file, bytes) => fs.writeFileSync(path.join(__dirname, 'assets', file), bytes);
save('icon.ico', Buffer.concat([header, ...images]));
save('icon.png', images.at(-1));
for (const size of [192, 512]) save('icon-' + size + '.png', render(size));
