/**
 * 命中掩码：窗口里每个逻辑像素是不是“实体”。落在实体上，点击由面板自己接收；落在别处，就穿透到后面的窗口。
 *
 * 掩码不是按窗口矩形算的，而是按皮肤声明的区域来算：
 *   - 带 data-hit 的元素是一个可点击的区域。它设了 border-image（九宫格），就取图片在这个点的 alpha；
 *     没设，就按元素自己的矩形算（圆角也算进去）。
 *   - 带 data-hit-always 的元素（输入框、结果项这些交互元素）永远是实体，就算皮肤忘了给它们所在的区域标 data-hit。
 * alpha 的阈值由皮肤的 hitThreshold 决定，默认 0.5。阴影是半透明的，会被判成“不是实体”，所以点击能穿过阴影。
 *
 * 这张掩码会交给 Rust：窗口一旦开始忽略鼠标事件，网页就收不到鼠标移动了，
 * 得由 Rust 按光标位置查掩码，再决定要不要忽略鼠标事件。
 *
 * 读轮廓图是要等的，量布局却必须一口气量完：中间一等，页面可能刚好重排，前后量的就不是同一帧了。
 * 所以分成两步：先 preloadHitImages 把图都读进来，之后 buildHitMask 是同步的，调用方可以把它和别的测量紧挨着做。
 */

/** 上、右、下、左 */
type Sides = [number, number, number, number];

const imageCache = new Map<string, Promise<ImageData>>();
/** 已经读进来的轮廓图，之后再用就不用等了 */
const loaded = new Map<string, ImageData>();

export interface HitMasks {
  /** 交给 Rust 的那一张：data-hit 的区域，加上 data-hit-always 的元素 */
  mask: Uint8Array;
  /** 只有 data-hit 元素画出来的部分，也就是皮肤真正画了轮廓的地方 */
  regions: Uint8Array;
  /** 加载不了的轮廓图。对应的区域已经退回到按矩形算，由皮肤体检报给作者 */
  brokenImages: string[];
}

/**
 * 把 data-hit 元素用到的轮廓图都读进来。读完之后 buildHitMask 就是同步的了。
 * 读不了的图不在这里报错：buildHitMask 会把它们记下来，按矩形算。
 */
export async function preloadHitImages(scope: ParentNode): Promise<void> {
  const urls = new Set<string>();
  for (const element of scope.querySelectorAll<HTMLElement>("[data-hit]")) {
    const source = imageUrl(getComputedStyle(element).borderImageSource);
    if (source) urls.add(source);
  }
  await Promise.all([...urls].map((url) => loadImageAlpha(url).catch(() => null)));
}

/** 按 scope 里 data-hit 和 data-hit-always 元素现在的布局画掩码。轮廓图要先 preloadHitImages，没读进来的按矩形算 */
export function buildHitMask(scope: ParentNode, width: number, height: number, threshold: number): HitMasks {
  const regions = new Uint8Array(width * height);
  const brokenImages: string[] = [];

  for (const element of scope.querySelectorAll<HTMLElement>("[data-hit]")) {
    const style = getComputedStyle(element);
    const source = imageUrl(style.borderImageSource);
    const image = source ? loaded.get(source) : undefined;
    if (source && image) {
      paintImage(regions, element, style, image, width, height, threshold);
      continue;
    }
    // 没有轮廓图，或者图读不了：按矩形算。读不了的记下来，皮肤体检会报给作者
    if (source) brokenImages.push(source);
    paintBox(regions, element, style, width, height);
  }

  const mask = regions.slice();
  for (const element of scope.querySelectorAll<HTMLElement>("[data-hit-always]")) {
    paintBox(mask, element, getComputedStyle(element), width, height);
  }
  return { mask, regions, brokenImages };
}

/** 游程编码：从 0 开始，依次是“非实体的长度、实体的长度、非实体的长度……”，传给 Rust 时比整张掩码小得多 */
export function encodeRuns(mask: Uint8Array): number[] {
  const runs: number[] = [];
  let value = 0;
  let run = 0;
  for (const current of mask) {
    if (current === value) {
      run++;
    } else {
      runs.push(run);
      value = current;
      run = 1;
    }
  }
  runs.push(run);
  return runs;
}

/** 计算样式里的 border-image-source 形如 url("…/panel@2x.png")；不是图片就返回 null */
export function imageUrl(source: string): string | null {
  const match = /^url\((['"]?)(.*?)\1\)$/i.exec(source.trim());
  return match ? match[2] : null;
}

/** 已经读进来的图片的 alpha（经 loadImageAlpha 读过）。没读过、读不了的都是 null */
export function loadedAlpha(url: string): ImageData | null {
  return loaded.get(url) ?? null;
}

/** 读一张图片每个像素的 alpha。图片读不了就抛出异常 */
export function loadImageAlpha(url: string): Promise<ImageData> {
  let pending = imageCache.get(url);
  if (!pending) {
    pending = (async () => {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("拿不到 2D 画布上下文");
      context.drawImage(image, 0, 0);
      const data = context.getImageData(0, 0, canvas.width, canvas.height);
      loaded.set(url, data);
      return data;
    })();
    pending.catch(() => {
      imageCache.delete(url);
      loaded.delete(url);
    });
    imageCache.set(url, pending);
  }
  return pending;
}

/** 计算样式里的 1 到 4 个值补成上右下左四个 */
function sides(text: string, parse: (part: string, index: number) => number): Sides {
  const parts = text.trim().split(/\s+/);
  const [top, right = top, bottom = top, left = right] = parts;
  return [parse(top, 0), parse(right, 1), parse(bottom, 2), parse(left, 3)];
}

// 下面几个函数导出来只是为了能单测

/** border-image-slice：图片像素数。写成百分数时按图片的宽高换算 */
export function slices(text: string, image: ImageData): Sides {
  return sides(
    text.replace(/\bfill\b/, ""),
    (part, index) => lengthInPx(part, index % 2 === 0 ? image.height : image.width),
  );
}

/** border-image-width：CSS 像素。
 *  写成 px 就是这个数；写成 auto 或者纯数字，按“1 个图片像素等于 1 个 CSS 像素”算（数字是倍数）；百分数按元素的宽高算 */
export function bands(text: string, slice: Sides, box: DOMRect): Sides {
  return sides(text, (part, index) => {
    if (part === "auto") return slice[index];
    if (part.endsWith("%")) return lengthInPx(part, index % 2 === 0 ? box.height : box.width);
    if (part.endsWith("px")) return lengthInPx(part, 0);
    const scale = Number(part);
    return Number.isFinite(scale) ? scale * slice[index] : slice[index];
  });
}

/** 一个长度写成 px 或者 %，换算成 px；别的写法（em、rem 之类）按 0 算 */
function lengthInPx(text: string, whole: number): number {
  if (text.endsWith("%")) return (Number(text.slice(0, -1)) / 100) * whole;
  return Number(text.replace("px", "")) || 0;
}

/**
 * 九宫格的逆映射：元素上的某个位置 -> 图片上的像素。
 * 上下两条固定带和左右两条固定带保持原样，中间那块被拉伸或者压缩。
 */
export function toImagePixel(position: number, size: number, leadBand: number, trailBand: number, leadSlice: number, trailSlice: number, imageSize: number): number {
  if (position < leadBand) return leadBand > 0 ? Math.floor((position / leadBand) * leadSlice) : 0;
  if (position < size - trailBand) {
    const middleBand = size - leadBand - trailBand;
    const middleSlice = imageSize - leadSlice - trailSlice;
    return Math.floor(leadSlice + (middleBand > 0 ? ((position - leadBand) / middleBand) * middleSlice : 0));
  }
  return Math.floor(imageSize - trailSlice + (trailBand > 0 ? ((position - (size - trailBand)) / trailBand) * trailSlice : 0));
}

function paintImage(mask: Uint8Array, element: HTMLElement, style: CSSStyleDeclaration, image: ImageData, width: number, height: number, threshold: number): void {
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;

  const slice = slices(style.borderImageSlice, image);
  const band = bands(style.borderImageWidth, slice, rect);
  const limit = threshold * 255;

  forEachPixel(rect, width, height, (x, y, left, top) => {
    const sx = toImagePixel(left, rect.width, band[3], band[1], slice[3], slice[1], image.width);
    const sy = toImagePixel(top, rect.height, band[0], band[2], slice[0], slice[2], image.height);
    if (sx < 0 || sy < 0 || sx >= image.width || sy >= image.height) return;
    if (image.data[(sy * image.width + sx) * 4 + 3] >= limit) mask[y * width + x] = 1;
  });
}

function paintBox(mask: Uint8Array, element: HTMLElement, style: CSSStyleDeclaration, width: number, height: number): void {
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;

  // 只认 px 写法的圆角；百分数、椭圆角按直角算
  const radius: Sides = [
    lengthInPx(style.borderTopLeftRadius.split(" ")[0] || "0", rect.height),
    lengthInPx(style.borderTopRightRadius.split(" ")[0] || "0", rect.height),
    lengthInPx(style.borderBottomRightRadius.split(" ")[0] || "0", rect.height),
    lengthInPx(style.borderBottomLeftRadius.split(" ")[0] || "0", rect.height),
  ];

  forEachPixel(rect, width, height, (x, y, left, top) => {
    if (insideRounded(left, top, rect.width, rect.height, radius)) mask[y * width + x] = 1;
  });
}

/** 遍历元素矩形和窗口相交的每个像素。left、top 是像素中心相对元素左上角的位置 */
function forEachPixel(rect: DOMRect, width: number, height: number, visit: (x: number, y: number, left: number, top: number) => void): void {
  const x0 = Math.max(0, Math.floor(rect.left));
  const x1 = Math.min(width, Math.ceil(rect.right));
  const y0 = Math.max(0, Math.floor(rect.top));
  const y1 = Math.min(height, Math.ceil(rect.bottom));
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) visit(x, y, x + 0.5 - rect.left, y + 0.5 - rect.top);
  }
}

/** 点在不在圆角矩形里：四个角各去掉圆弧外面的一小块 */
export function insideRounded(left: number, top: number, width: number, height: number, [topLeft, topRight, bottomRight, bottomLeft]: Sides): boolean {
  // 相邻两个圆角加起来超过边长时，按 CSS 的规则把它们按比例缩小（border-radius: 999px 会变成胶囊形）
  const shrink = Math.min(
    1,
    width / (topLeft + topRight),
    height / (topRight + bottomRight),
    width / (bottomRight + bottomLeft),
    height / (bottomLeft + topLeft),
  );
  // 每个角：半径，圆心的 x，圆心的 y
  const corners: Array<[number, number, number]> = [
    [topLeft * shrink, topLeft * shrink, topLeft * shrink],
    [topRight * shrink, width - topRight * shrink, topRight * shrink],
    [bottomRight * shrink, width - bottomRight * shrink, height - bottomRight * shrink],
    [bottomLeft * shrink, bottomLeft * shrink, height - bottomLeft * shrink],
  ];
  for (const [radius, centerX, centerY] of corners) {
    if (radius <= 0) continue;
    const dx = left - centerX;
    const dy = top - centerY;
    // 落在角落那个 radius×radius 的小方块里、又在圆弧之外
    if (Math.abs(dx) < radius && Math.abs(dy) < radius && dx * dx + dy * dy > radius * radius) return false;
  }
  return true;
}
