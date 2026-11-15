// 生成多尺寸 ICO（零依赖）：给 client/icons/icon.ico 一个真实可用的图标。
// 图形：WBET 标识 = 电光蓝底 + 白色 W 笔画 + 荧光黄底线（与 tokens.css / 导航标识同源）。
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "client/icons/icon.ico");
const SIZES = [16, 32, 48, 64, 128, 256];

const BG = [0, 0, 242, 255]; // Hermes primary #0000f2
const FG = [255, 255, 255, 255];
const MARK = [242, 242, 0, 255]; // Hermes accent #f2f200

function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of buf) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function draw(size) {
  const px = Buffer.alloc(size * size * 4);
  const r = Math.max(2, Math.round(size * 0.14)); // 圆角
  const inside = (x, y) => {
    if (x >= r && x < size - r) return true;
    if (y >= r && y < size - r) return true;
    const cx = x < r ? r : size - 1 - r;
    const cy = y < r ? r : size - 1 - r;
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
  };
  // W 笔画：五个折点，线宽随尺寸缩放
  const pts = [
    [0.2, 0.28],
    [0.34, 0.68],
    [0.5, 0.42],
    [0.66, 0.68],
    [0.8, 0.28],
  ].map(([x, y]) => [x * size, y * size]);
  const thick = Math.max(1.2, size * 0.09);
  const distToSegment = (x, y, [x0, y0], [x1, y1]) => {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / len2));
    return Math.hypot(x - (x0 + t * dx), y - (y0 + t * dy));
  };
  // 底部强调色底线（WBET 标识的荧光黄）
  const barY0 = Math.round(size * 0.76);
  const barY1 = Math.max(barY0 + 1, Math.round(size * 0.83));
  const barX0 = Math.round(size * 0.2);
  const barX1 = Math.round(size * 0.8);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = (y * size + x) * 4;
      if (!inside(x, y)) continue;
      let c = BG;
      if (y >= barY0 && y < barY1 && x >= barX0 && x < barX1) c = MARK;
      for (let k = 0; k < pts.length - 1; k += 1) {
        if (distToSegment(x + 0.5, y + 0.5, pts[k], pts[k + 1]) <= thick / 2) {
          c = FG;
          break;
        }
      }
      px[i] = c[0];
      px[i + 1] = c[1];
      px[i + 2] = c[2];
      px[i + 3] = c[3];
    }
  }
  return px;
}

function png(size) {
  const px = draw(size);
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0; // filter none
    px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const images = SIZES.map((s) => ({ size: s, data: png(s) }));
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(images.length, 4);
let offset = 6 + images.length * 16;
const entries = [];
for (const img of images) {
  const e = Buffer.alloc(16);
  e[0] = img.size === 256 ? 0 : img.size;
  e[1] = img.size === 256 ? 0 : img.size;
  e[2] = 0;
  e[3] = 0;
  e.writeUInt16LE(1, 4);
  e.writeUInt16LE(32, 6);
  e.writeUInt32LE(img.data.length, 8);
  e.writeUInt32LE(offset, 12);
  offset += img.data.length;
  entries.push(e);
}
writeFileSync(OUT, Buffer.concat([header, ...entries, ...images.map((i) => i.data)]));
console.log(`[icon] wrote ${path.relative(ROOT, OUT)} (${SIZES.join("/")} px)`);
