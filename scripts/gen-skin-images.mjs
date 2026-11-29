// 生成皮肤用的异形图：带透明通道的 PNG，边缘抗锯齿，阴影烘在图里，可以按九宫格拉伸。
//
// 用法：node scripts/gen-skin-images.mjs
//
// 每张图由下面 IMAGES 里的一项描述。图四周留出透明边距给阴影，
// 所以九宫格的切片 = 边距 + 这个方向上必须保持原样的部分（圆角、尾巴、缺口）。算出来的切片会打印出来，
// 要抄到对应皮肤的 CSS 里（border-image 那一行的切片值是图片像素，宽度是 CSS 像素）。
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// 单位都是逻辑像素。SCALE 是图片倍率：2 表示图是显示尺寸的 2 倍（Retina）
const SCALE = 2;

/** 圆角：tl 左上、tr 右上、br 右下、bl 左下 */
const IMAGES = [
  {
    file: "public/skins/default/assets/panel@2x.png",
    margin: { top: 36, right: 36, bottom: 36, left: 36 },
    body: [480, 220],
    radii: { tl: 30, tr: 12, br: 24, bl: 8 },
    tail: { x: 64, half: 18, len: 30, overlap: 6, round: 3 },
    notch: { y: 34, r: 20 },
    color: [0x23, 0x2b, 0x3d],
    alpha: 0.78,
    shadow: { sigma: 9, offsetY: 12, alpha: 0.38 },
  },
  {
    file: "public/skins/split/assets/bar@2x.png",
    margin: { top: 22, right: 30, bottom: 22, left: 30 },
    body: [368, 56],
    radii: { tl: 18, tr: 18, br: 18, bl: 18 },
    color: [0xfc, 0xfc, 0xfe],
    alpha: 0.94,
    shadow: { sigma: 6, offsetY: 5, alpha: 0.2 },
  },
  {
    file: "public/skins/split/assets/card@2x.png",
    margin: { top: 22, right: 30, bottom: 26, left: 30 },
    body: [368, 96],
    radii: { tl: 20, tr: 20, br: 20, bl: 20 },
    color: [0xff, 0xff, 0xff],
    alpha: 0.96,
    shadow: { sigma: 7, offsetY: 7, alpha: 0.2 },
  },
];

// ---- 带符号距离函数（负值在形状内部） --------------------------------------
const clamp = (lo, hi, v) => Math.min(hi, Math.max(lo, v));

function sdRoundRect(px, py, hx, hy, r) {
  const radius = px < 0 ? (py < 0 ? r.tl : r.bl) : py < 0 ? r.tr : r.br;
  const qx = Math.abs(px) - (hx - radius);
  const qy = Math.abs(py) - (hy - radius);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - radius;
}

/** Inigo Quilez 的精确三角形距离 */
function sdTriangle(px, py, [x0, y0], [x1, y1], [x2, y2]) {
  const e = [
    [x1 - x0, y1 - y0],
    [x2 - x1, y2 - y1],
    [x0 - x2, y0 - y2],
  ];
  const v = [
    [px - x0, py - y0],
    [px - x1, py - y1],
    [px - x2, py - y2],
  ];
  const s = Math.sign(e[0][0] * e[2][1] - e[0][1] * e[2][0]);
  let best = [Infinity, Infinity];
  for (let k = 0; k < 3; k++) {
    const [ex, ey] = e[k];
    const [vx, vy] = v[k];
    const t = clamp(0, 1, (vx * ex + vy * ey) / (ex * ex + ey * ey));
    const dx = vx - ex * t;
    const dy = vy - ey * t;
    best = [Math.min(best[0], dx * dx + dy * dy), Math.min(best[1], s * (vx * ey - vy * ex))];
  }
  return -Math.sqrt(best[0]) * Math.sign(best[1]);
}

/** 本体坐标系：(0, 0) 是本体左上角 */
function shapeDistance(image, x, y) {
  const [bodyWidth, bodyHeight] = image.body;
  let distance = sdRoundRect(x - bodyWidth / 2, y - bodyHeight / 2, bodyWidth / 2, bodyHeight / 2, image.radii);

  // 底部的尖角：三角形先画小一圈，再用“距离减 round”外扩，得到带圆角的尖角，尖端正好在本体下方 len 处
  const tail = image.tail;
  if (tail) {
    const baseY = bodyHeight - tail.overlap;
    const triangle = sdTriangle(x, y, [tail.x, bodyHeight + tail.len - tail.round], [tail.x + tail.half, baseY], [tail.x - tail.half, baseY]);
    distance = Math.min(distance, triangle - tail.round);
  }

  // 右边缘上的内凹缺口
  const notch = image.notch;
  if (notch) distance = Math.max(distance, -(Math.hypot(x - bodyWidth, y - notch.y) - notch.r));

  return distance;
}

/** 这个方向上必须保持原样的长度：有尾巴、缺口就按它们算，否则按两个圆角里较大的那个算 */
function slicesOf(image) {
  const { radii, tail, notch, margin } = image;
  return {
    top: margin.top + (notch ? notch.y + notch.r + 2 : Math.max(radii.tl, radii.tr)),
    right: margin.right + (notch ? notch.r : Math.max(radii.tr, radii.br)),
    bottom: margin.bottom + (tail ? tail.len : Math.max(radii.br, radii.bl)),
    left: margin.left + Math.max(radii.tl, radii.bl),
  };
}

// ---- 渲染 -----------------------------------------------------------------
function render(image) {
  const { margin } = image;
  const width0 = image.body[0] + margin.left + margin.right;
  const height0 = margin.top + image.body[1] + (image.tail ? image.tail.len : 0) + margin.bottom;
  const width = width0 * SCALE;
  const height = height0 * SCALE;

  const coverage = new Float32Array(width * height);
  for (let j = 0; j < height; j++) {
    const y = (j + 0.5) / SCALE - margin.top;
    for (let i = 0; i < width; i++) {
      coverage[j * width + i] = clamp(0, 1, 0.5 - shapeDistance(image, (i + 0.5) / SCALE - margin.left, y) * SCALE);
    }
  }

  const blurred = gaussianBlur(coverage, width, height, image.shadow.sigma * SCALE);
  const offset = image.shadow.offsetY * SCALE;

  const rgba = Buffer.alloc(width * height * 4);
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const index = j * width + i;
      const cover = coverage[index];
      const alphaBody = cover * image.alpha;
      // 阴影只画在轮廓之外，这样本体各处的透明度都是同一个值
      const source = j - offset >= 0 ? blurred[(j - offset) * width + i] : 0;
      const alphaShadow = image.shadow.alpha * source * (1 - cover);
      const alphaOut = alphaBody + alphaShadow * (1 - alphaBody);
      // 先按预乘 alpha 合成，再还原成 PNG 用的直通 alpha
      for (let c = 0; c < 3; c++) rgba[index * 4 + c] = Math.round((image.color[c] * alphaBody) / (alphaOut || 1));
      rgba[index * 4 + 3] = Math.round(alphaOut * 255);
    }
  }
  return { width, height, width0, height0, rgba };
}

function gaussianBlur(source, width, height, sigma) {
  const radius = Math.ceil(sigma * 2.6);
  const kernel = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let k = -radius; k <= radius; k++) {
    const weight = Math.exp(-(k * k) / (2 * sigma * sigma));
    kernel[k + radius] = weight;
    sum += weight;
  }
  for (let k = 0; k < kernel.length; k++) kernel[k] /= sum;

  const temporary = new Float32Array(width * height);
  const output = new Float32Array(width * height);
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) acc += source[j * width + clamp(0, width - 1, i + k)] * kernel[k + radius];
      temporary[j * width + i] = acc;
    }
  }
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) acc += temporary[clamp(0, height - 1, j + k) * width + i] * kernel[k + radius];
      output[j * width + i] = acc;
    }
  }
  return output;
}

// ---- 编码 PNG -------------------------------------------------------------
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buffer) => {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};

function encodePng(width, height, pixels) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // 过滤器类型 0（不过滤）
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // 位深
  header[9] = 6; // 颜色类型 6：RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---- 输出 -----------------------------------------------------------------
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
for (const image of IMAGES) {
  const { width, height, width0, height0, rgba } = render(image);
  const file = join(root, image.file);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, encodePng(width, height, rgba));

  // 本体中心必须是“本体 alpha”，四个角必须是 0
  const alphaAt = (x, y) => rgba[((Math.round(y * SCALE)) * width + Math.round(x * SCALE)) * 4 + 3];
  const center = alphaAt(image.margin.left + image.body[0] / 2, image.margin.top + image.body[1] / 2);
  const corners = [alphaAt(2, 2), alphaAt(width0 - 3, 2), alphaAt(2, height0 - 3), alphaAt(width0 - 3, height0 - 3)];
  const ok = center === Math.round(image.alpha * 255) && corners.every((a) => a === 0);

  const slices = slicesOf(image);
  const order = ["top", "right", "bottom", "left"];
  const css = order.map((side) => slices[side]).join("px ") + "px";
  const slice = order.map((side) => slices[side] * SCALE).join(" ");
  console.log(`${ok ? "ok  " : "FAIL"} ${image.file}`);
  console.log(`     ${width0}x${height0} 逻辑像素（${width}x${height} 图片像素）；本体中心 alpha = ${center}，四角 = [${corners}]`);
  console.log(`     border: ${css};`);
  console.log(`     border-image: url("…") ${slice} fill / ${css} stretch;`);
}
