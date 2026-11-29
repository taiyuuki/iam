import { describe, expect, it } from "vitest";
import { bands, encodeRuns, insideRounded, slices, toImagePixel } from "./hitMask";

/** slices 只用到图片的宽高，bands 只用到盒子的宽高 */
const image = (width: number, height: number) => ({ width, height }) as unknown as ImageData;
const rect = (width: number, height: number) => ({ width, height }) as unknown as DOMRect;

/** Rust 那边（click_through.rs 的 set_hit_mask）就是这么解的 */
function decode(width: number, height: number, runs: number[]): Uint8Array {
  const mask = new Uint8Array(width * height);
  let offset = 0;
  let value = 0;
  for (const run of runs) {
    mask.fill(value, offset, offset + run);
    offset += run;
    value ^= 1;
  }
  return mask;
}

describe("encodeRuns", () => {
  it("从“非实体”开始，交替写每种值的个数", () => {
    expect(encodeRuns(Uint8Array.from([0, 0, 1, 1, 0]))).toEqual([2, 2, 1]);
  });

  it("第一个像素就是实体时，第一段写 0", () => {
    expect(encodeRuns(Uint8Array.from([1, 1, 0]))).toEqual([0, 2, 1]);
  });

  it("整张都一样", () => {
    expect(encodeRuns(new Uint8Array(3))).toEqual([3]);
    expect(encodeRuns(Uint8Array.from([1, 1, 1]))).toEqual([0, 3]);
  });

  it("Rust 那边按同样的规则解回来，得到的是同一张掩码", () => {
    // 一张 37×23 的掩码，图案用固定的伪随机数生成，每次都一样
    const width = 37;
    const height = 23;
    const mask = Uint8Array.from({ length: width * height }, (_, index) => ((index * 2654435761) >>> 0) % 5 < 2 ? 1 : 0);
    expect(decode(width, height, encodeRuns(mask))).toEqual(mask);
  });
});

describe("insideRounded", () => {
  // 100×50 的盒子，四个角都是 10
  const inside = (x: number, y: number) => insideRounded(x, y, 100, 50, [10, 10, 10, 10]);

  it("没有圆角时整个盒子都算", () => {
    expect(insideRounded(0.5, 0.5, 100, 50, [0, 0, 0, 0])).toBe(true);
    expect(insideRounded(99.5, 49.5, 100, 50, [0, 0, 0, 0])).toBe(true);
  });

  it("四个角上、圆弧之外的不算", () => {
    expect(inside(1.5, 1.5)).toBe(false);
    expect(inside(2, 2)).toBe(false);
    expect(inside(97.5, 1.5)).toBe(false);
    expect(inside(97.5, 47.5)).toBe(false);
    expect(inside(2, 47.5)).toBe(false);
  });

  it("圆弧之内的算，贴着边的也算", () => {
    expect(inside(10.5, 0.5)).toBe(true);
    expect(inside(6, 2)).toBe(true);
    expect(inside(9.5, 9.5)).toBe(true);
  });

  it("离开角落那一小块之后，有没有圆角都一样", () => {
    expect(inside(10.5, 1.5)).toBe(true);
    expect(inside(1.5, 10.5)).toBe(true);
    expect(inside(50, 25)).toBe(true);
  });

  it("每个角的半径可以不一样", () => {
    // 只有左上角是圆的
    expect(insideRounded(2, 2, 100, 50, [10, 0, 0, 0])).toBe(false);
    expect(insideRounded(97, 2, 100, 50, [10, 0, 0, 0])).toBe(true);
  });

  it("圆角比盒子还大时，按 CSS 的规则缩小：200×40 的盒子写 999px 是胶囊形", () => {
    const pill = (x: number, y: number) => insideRounded(x, y, 200, 40, [999, 999, 999, 999]);
    expect(pill(0.5, 20)).toBe(true);
    expect(pill(100, 0.5)).toBe(true);
    expect(pill(0.5, 0.5)).toBe(false);
    expect(pill(199.5, 39.5)).toBe(false);
    // 缩小之后每个角的半径是 20：(1, 6) 离圆心 (20, 20) 约 23.8，在圆弧之外
    expect(pill(1, 6)).toBe(false);
  });
});

describe("slices（border-image-slice）", () => {
  it("图片像素数：1 到 4 个值补成上右下左", () => {
    expect(slices("184 112 132 132", image(552, 620))).toEqual([184, 112, 132, 132]);
    expect(slices("10", image(200, 100))).toEqual([10, 10, 10, 10]);
    expect(slices("10 20", image(200, 100))).toEqual([10, 20, 10, 20]);
  });

  it("百分数：上下按图片的高算，左右按图片的宽算", () => {
    expect(slices("50%", image(200, 100))).toEqual([50, 100, 50, 100]);
  });

  it("fill 关键字不算数", () => {
    expect(slices("184 fill", image(200, 100))).toEqual([184, 184, 184, 184]);
  });
});

describe("bands（border-image-width）", () => {
  const slice: [number, number, number, number] = [184, 112, 132, 132];

  it("写成 px 就是这个数", () => {
    expect(bands("92px 56px 66px 66px", slice, rect(552, 429))).toEqual([92, 56, 66, 66]);
  });

  it("auto 就是切片值；纯数字是切片值的倍数", () => {
    expect(bands("auto", slice, rect(552, 429))).toEqual(slice);
    expect(bands("0.5", slice, rect(552, 429))).toEqual([92, 56, 66, 66]);
  });

  it("百分数按元素的宽高算", () => {
    expect(bands("50%", slice, rect(552, 429))).toEqual([214.5, 276, 214.5, 276]);
  });

  it("看不懂的写法退回切片值", () => {
    expect(bands("bogus", slice, rect(552, 429))).toEqual(slice);
  });
});

describe("toImagePixel（九宫格的逆映射）", () => {
  // 元素 100，两条固定带各 20；图片 200，两段切片各 40
  const pixel = (position: number) => toImagePixel(position, 100, 20, 20, 40, 40, 200);

  it("固定带里按比例映射到图片的边缘", () => {
    expect(pixel(0)).toBe(0);
    expect(pixel(10)).toBe(20);
    expect(pixel(19.5)).toBe(39);
    expect(pixel(80)).toBe(160);
    expect(pixel(99.5)).toBe(199);
  });

  it("中间被拉伸的部分映射到图片的中间", () => {
    expect(pixel(20)).toBe(40);
    expect(pixel(50)).toBe(100);
    expect(pixel(79.5)).toBe(159);
  });

  it("没有固定带时整个方向都是拉伸的", () => {
    expect(toImagePixel(25, 100, 0, 0, 40, 40, 200)).toBe(70);
  });

  it("固定带比切片长（被拉大）时也是按比例", () => {
    expect(toImagePixel(15, 100, 30, 0, 40, 0, 200)).toBe(20);
  });
});
