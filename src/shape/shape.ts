/**
 * 异形图的形状生成器：一个圆角矩形，可以带一条尾巴、一个缺口，阴影烘在图里，按九宫格拉伸。
 *
 * 这里全是纯函数，不碰文件、不碰浏览器：命令行（scripts/gen-skin-images.mjs）和以后的皮肤编辑器共用。
 * 描述一个形状（Shape）之后：
 *   layout()  算出整张图多大、九宫格的四条边各多宽
 *   paint()   把图画成像素
 *   css()     生成皮肤要用的样式：九宫格那两行，加上边距、本体大小这些变量
 *
 * 单位都是逻辑像素。图按 scale 倍画（2 表示 Retina 用的 2x 图）。
 */

/** 四条边：上、右、下、左 */
export interface Sides {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** 四个角：左上、右上、右下、左下 */
export interface Corners {
  tl: number;
  tr: number;
  br: number;
  bl: number;
}

export interface Shape {
  /** 名字。图片叫 <名字>@2x.png，CSS 变量叫 --<名字>-… */
  name: string;
  /** 把九宫格的样式写到哪个选择器上。不写就只出变量 */
  selector?: string;
  /** 图片放在哪，相对皮肤目录。不写就是 assets/<名字>@<倍率>x.png */
  file?: string;
  /** 图片四周的透明边距：给阴影留的 */
  margin: Sides;
  /** 本体的大小：[宽, 高] */
  body: [number, number];
  /** 四个圆角的半径 */
  radii: Corners;
  /** 底部伸出去的尖角。x 是尖端在本体底边上的位置，half 是半宽，len 是伸出本体多长 */
  tail?: { x: number; half: number; len: number; overlap: number; round: number };
  /** 右边缘上的内凹缺口：圆心在右边缘上 y 处，半径 r */
  notch?: { y: number; r: number };
  /** 本体的颜色 */
  color: [number, number, number];
  /** 本体的不透明度 */
  alpha: number;
  /** 阴影：模糊半径 sigma、往下挪 offsetY、不透明度 alpha */
  shadow: { sigma: number; offsetY: number; alpha: number };
}

export interface ShapeLayout {
  /** 整张图的逻辑尺寸：边距 + 本体 + 尾巴 */
  width: number;
  height: number;
  /** 九宫格四条边要保持原样的宽度：边距，加上这条边上必须保持原样的部分（圆角、尾巴、缺口） */
  slices: Sides;
}

/** 画好的图：尺寸是图片像素，rgba 是每像素四个字节（直通 alpha，不是预乘的） */
export interface Painted {
  width: number;
  height: number;
  rgba: Uint8Array;
}

const clamp = (lo: number, hi: number, v: number): number => Math.min(hi, Math.max(lo, v));

/** 四条边写成 CSS 的顺序 */
const edgeValues = (sides: Sides): number[] => [sides.top, sides.right, sides.bottom, sides.left];

/** 图片文件：描述里写了就用它，不然是 assets/<名字>@<倍率>x.png */
export function imageFile(shape: Shape, scale: number): string {
  return shape.file ?? `assets/${shape.name}@${scale}x.png`;
}

/** 排版：整张图多大，九宫格的四条边各多宽 */
export function layout(shape: Shape): ShapeLayout {
  const { margin, body, radii, tail, notch } = shape;
  return {
    width: body[0] + margin.left + margin.right,
    height: body[1] + (tail ? tail.len : 0) + margin.top + margin.bottom,
    // 这个方向上必须保持原样的长度：有尾巴、缺口就按它们算，否则按两个圆角里较大的那个算
    slices: {
      top: margin.top + (notch ? notch.y + notch.r + 2 : Math.max(radii.tl, radii.tr)),
      right: margin.right + (notch ? notch.r : Math.max(radii.tr, radii.br)),
      bottom: margin.bottom + (tail ? tail.len : Math.max(radii.br, radii.bl)),
      left: margin.left + Math.max(radii.tl, radii.bl),
    },
  };
}

// ---- 带符号距离函数（负值在形状内部） --------------------------------------

function sdRoundRect(px: number, py: number, hx: number, hy: number, r: Corners): number {
  const radius = px < 0 ? (py < 0 ? r.tl : r.bl) : py < 0 ? r.tr : r.br;
  const qx = Math.abs(px) - (hx - radius);
  const qy = Math.abs(py) - (hy - radius);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - radius;
}

type Point = [number, number];

/** Inigo Quilez 的精确三角形距离 */
function sdTriangle(px: number, py: number, [x0, y0]: Point, [x1, y1]: Point, [x2, y2]: Point): number {
  const e: Point[] = [
    [x1 - x0, y1 - y0],
    [x2 - x1, y2 - y1],
    [x0 - x2, y0 - y2],
  ];
  const v: Point[] = [
    [px - x0, py - y0],
    [px - x1, py - y1],
    [px - x2, py - y2],
  ];
  const s = Math.sign(e[0][0] * e[2][1] - e[0][1] * e[2][0]);
  let best: Point = [Infinity, Infinity];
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

/** 本体坐标系（(0, 0) 是本体左上角）下，一个点到形状边缘的距离 */
function shapeDistance(shape: Shape, x: number, y: number): number {
  const [bodyWidth, bodyHeight] = shape.body;
  let distance = sdRoundRect(x - bodyWidth / 2, y - bodyHeight / 2, bodyWidth / 2, bodyHeight / 2, shape.radii);

  // 底部的尖角：三角形先画小一圈，再用“距离减 round”外扩，得到带圆角的尖角，尖端正好在本体下方 len 处
  const tail = shape.tail;
  if (tail) {
    const baseY = bodyHeight - tail.overlap;
    const triangle = sdTriangle(
      x,
      y,
      [tail.x, bodyHeight + tail.len - tail.round],
      [tail.x + tail.half, baseY],
      [tail.x - tail.half, baseY],
    );
    distance = Math.min(distance, triangle - tail.round);
  }

  // 右边缘上的内凹缺口
  const notch = shape.notch;
  if (notch) distance = Math.max(distance, -(Math.hypot(x - bodyWidth, y - notch.y) - notch.r));

  return distance;
}

function gaussianBlur(source: Float32Array, width: number, height: number, sigma: number): Float32Array {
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

/** 把形状画成图：按距离函数算每个像素被本体盖住多少，再把它的模糊当成阴影（只画在轮廓之外，叠在本体下方） */
export function paint(shape: Shape, scale: number): Painted {
  const { margin } = shape;
  const { width: width0, height: height0 } = layout(shape);
  const width = width0 * scale;
  const height = height0 * scale;

  const coverage = new Float32Array(width * height);
  for (let j = 0; j < height; j++) {
    const y = (j + 0.5) / scale - margin.top;
    for (let i = 0; i < width; i++) {
      coverage[j * width + i] = clamp(0, 1, 0.5 - shapeDistance(shape, (i + 0.5) / scale - margin.left, y) * scale);
    }
  }

  const blurred = gaussianBlur(coverage, width, height, shape.shadow.sigma * scale);
  const offset = shape.shadow.offsetY * scale;

  const rgba = new Uint8Array(width * height * 4);
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const index = j * width + i;
      const cover = coverage[index];
      const alphaBody = cover * shape.alpha;
      // 阴影只画在轮廓之外，这样本体各处的透明度都是同一个值
      const source = j - offset >= 0 ? blurred[(j - offset) * width + i] : 0;
      const alphaShadow = shape.shadow.alpha * source * (1 - cover);
      const alphaOut = alphaBody + alphaShadow * (1 - alphaBody);
      // 先按预乘 alpha 合成，再还原成 PNG 用的直通 alpha
      for (let c = 0; c < 3; c++) rgba[index * 4 + c] = Math.round((shape.color[c] * alphaBody) / (alphaOut || 1));
      rgba[index * 4 + 3] = Math.round(alphaOut * 255);
    }
  }
  return { width, height, rgba };
}

/** 图上某个逻辑位置（相对整张图的左上角）的 alpha，0–255 */
export function alphaAt(painted: Painted, x: number, y: number, scale: number): number {
  return painted.rgba[(Math.round(y * scale) * painted.width + Math.round(x * scale)) * 4 + 3];
}

/** 自检：本体中心必须是不透明度乘 255，四个角必须全透明。返回看到的值，ok 说明都对 */
export function check(shape: Shape, painted: Painted, scale: number): { center: number; corners: number[]; ok: boolean } {
  const center = alphaAt(painted, shape.margin.left + shape.body[0] / 2, shape.margin.top + shape.body[1] / 2, scale);
  const width0 = painted.width / scale;
  const height0 = painted.height / scale;
  const corners = [alphaAt(painted, 2, 2, scale), alphaAt(painted, width0 - 3, 2, scale), alphaAt(painted, 2, height0 - 3, scale), alphaAt(painted, width0 - 3, height0 - 3, scale)];
  return { center, corners, ok: center === Math.round(shape.alpha * 255) && corners.every((alpha) => alpha === 0) };
}

/** 一组形状的样式：:root 上的变量，加上写了 selector 的形状的九宫格 */
export function css(shapes: Shape[], scale: number): string {
  const variables = shapes.map((shape) => {
    const { margin, body, tail } = shape;
    const { slices } = layout(shape);
    return [
      `/* ${shape.name}：图片四周的透明边距、本体的大小${tail ? "、伸出去的尾巴" : ""} */`,
      ...edgeValues(margin).map((value, index) => `--${shape.name}-margin-${EDGE_NAMES[index]}: ${value}px;`),
      `--${shape.name}-body-width: ${body[0]}px;`,
      `--${shape.name}-body-height: ${body[1]}px;`,
      ...(tail ? [`--${shape.name}-tail: ${tail.len}px;`] : []),
      ...edgeValues(slices).map((value, index) => `--${shape.name}-slice-${EDGE_NAMES[index]}: ${value}px;`),
    ].join("\n");
  });

  const rules = shapes.flatMap((shape) => {
    if (!shape.selector) return [];
    const widths = edgeValues(layout(shape).slices);
    const cut = widths.map((value) => value * scale).join(" ");
    const band = widths.map((value) => `${value}px`).join(" ");
    return [
      `/* ${shape.name}：切片值是图片像素（${scale}x 图），宽度是逻辑像素 */`,
      `${shape.selector} {`,
      // border 这个简写只能带一个宽度，四条边不一样得用 border-width；样式和颜色先在这里定下来
      `  border: 0 solid transparent;`,
      `  border-width: ${band};`,
      `  border-image: url("${imageFile(shape, scale)}") ${cut} fill / ${band} stretch;`,
      `}`,
      "",
    ];
  });

  const indented = variables.join("\n\n").replace(/^.+/gm, "  $&");
  return [
    "/* 这个文件是 scripts/gen-skin-images.mjs 从 shapes.json 生成的，不要手改：改 shapes.json，再运行它 */",
    ":root {",
    indented,
    "}",
    "",
    ...rules,
    "",
  ].join("\n");
}

const EDGE_NAMES = ["top", "right", "bottom", "left"] as const;
