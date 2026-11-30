// @ts-expect-error 没有 @types/node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error 类型检查不看 scripts 里的 .mjs
import { buildSkin, readShapes, SCALE } from "../../scripts/gen-skin-images.mjs";
import { alphaAt, check, css, layout, paint, type Shape } from "./shape";

/** 内置皮肤的形状描述。glob 在跑测试之前就把文件读好了 */
const described = Object.entries(import.meta.glob<Shape[]>("../../public/skins/*/shapes.json", { eager: true, import: "default" })).map(
  ([path, shapes]) => ({ skin: path.match(/skins\/([^/]+)\//)?.[1] ?? "", shapes }),
);

const panel = described.find((entry) => entry.skin === "default")?.shapes[0];

describe("layout（整张图多大，九宫格的四条边各多宽）", () => {
  it.each([
    ["default", "panel", { top: 92, right: 56, bottom: 66, left: 66 }, [552, 322]],
    ["split", "bar", { top: 40, right: 48, bottom: 40, left: 48 }, [428, 100]],
    ["split", "card", { top: 42, right: 50, bottom: 46, left: 50 }, [428, 144]],
  ])("%s 的 %s：切片 %j、尺寸 %j", (skin, name, slices, size) => {
    const shape = described.find((entry) => entry.skin === skin)?.shapes.find((one) => one.name === name);
    if (!shape) throw new Error(`找不到 ${skin} 的 ${name}`);
    // 这些数以前是手抄进皮肤的 CSS 里的（border 和 border-image 的那几行），生成器拆开之后不能变
    expect(layout(shape)).toEqual({ width: size[0], height: size[1], slices });
  });

  it("边 = 边距 + 这个方向上必须保持原样的部分：有尾巴、缺口的按它们算，不然按较大的圆角算", () => {
    const plain: Shape = {
      name: "plain",
      margin: { top: 10, right: 20, bottom: 30, left: 40 },
      body: [100, 80],
      radii: { tl: 12, tr: 8, br: 30, bl: 5 },
      color: [0, 0, 0],
      alpha: 1,
      shadow: { sigma: 4, offsetY: 2, alpha: 0.3 },
    };
    expect(layout(plain)).toEqual({ width: 160, height: 120, slices: { top: 22, right: 50, bottom: 60, left: 52 } });
  });
});

describe("paint（画图）", () => {
  it.each(described.flatMap((entry) => entry.shapes.map((shape) => [entry.skin, shape.name, shape] as const)))(
    "$0 的 $1：重新画的图和仓库里的逐字节一样",
    (skin, _name, shape) => {
      const generated: Uint8Array = buildSkin([shape]).files[0].png;
      const stored = new Uint8Array(readFileSync(new URL(`../../public/skins/${skin}/${shape.file ?? `assets/${shape.name}@2x.png`}`, import.meta.url)));
      const same = generated.length === stored.length && generated.every((byte, index) => byte === stored[index]);
      expect(same, `${shape.name}@2x.png 和按 shapes.json 重新生成的不一样：改了 shapes.json 之后要运行 node scripts/gen-skin-images.mjs`).toBe(true);
    },
  );

  it("自检：本体中心是本体的不透明度，四个角全透明", () => {
    for (const { shapes } of described) {
      for (const shape of shapes) expect(check(shape, paint(shape, SCALE), SCALE).ok, shape.name).toBe(true);
    }
  });

  it("形状之内是实体，形状之外（圆角外、尾巴两侧、缺口里）只剩阴影", () => {
    if (!panel) throw new Error("找不到默认皮肤的形状描述");
    const painted = paint(panel, SCALE);
    const at = (x: number, y: number): number => alphaAt(painted, x, y, SCALE);
    const { left, top } = panel.margin;
    const [width, height] = panel.body;
    // 本体的不透明度是 0.78
    expect(at(left + width / 2, top + height / 2)).toBe(199);
    // 尾巴的尖端在本体下方 len 处
    expect(at(left + panel.tail!.x, top + height + panel.tail!.len - 4)).toBe(199);
    // 尾巴旁边、缺口正中、左上角圆角外：都不到一半
    for (const [x, y] of [
      [left + panel.tail!.x + 80, top + height + 15],
      [left + width, top + panel.notch!.y],
      [left + 3, top + 3],
    ] as const) {
      expect(at(x, y)).toBeLessThan(128);
    }
  });
});

describe("css（生成的样式）", () => {
  it("九宫格那两行和变量：数值和以前手抄的一样", () => {
    if (!panel) throw new Error("找不到默认皮肤的形状描述");
    const text = css([panel], 2);
    expect(text).toContain(".panel-bg {\n  border: 0 solid transparent;\n  border-width: 92px 56px 66px 66px;");
    expect(text).toContain('border-image: url("assets/panel@2x.png") 184 112 132 132 fill / 92px 56px 66px 66px stretch;');
    for (const variable of [
      "--panel-margin-top: 36px",
      "--panel-margin-left: 36px",
      "--panel-body-width: 480px",
      "--panel-body-height: 220px",
      "--panel-tail: 30px",
      "--panel-slice-top: 92px",
      "--panel-slice-left: 66px",
    ]) {
      expect(text).toContain(variable);
    }
  });

  it("没写 selector 的形状只出变量", () => {
    const text = css([{ ...panel!, selector: undefined, tail: undefined }], 2);
    expect(text).toContain("--panel-margin-top: 36px;");
    expect(text).not.toContain("border");
    expect(text).not.toContain("tail");
  });

  it("border 简写只带一个宽度：四条边不一样得写 border-width，不然整条声明不合法、边框会是 0", () => {
    const rules = css([panel!], 2).split("\n").filter((line) => /border(-width)?:/.test(line));
    expect(rules).toEqual(["  border: 0 solid transparent;", "  border-width: 92px 56px 66px 66px;"]);
  });

  it("文件开头说明它是生成的", () => {
    expect(css([panel!], 2).startsWith("/* 这个文件是 scripts/gen-skin-images.mjs 从 shapes.json 生成的，不要手改")).toBe(true);
  });
});

describe("readShapes（读 shapes.json）", () => {
  it("名字会成为 CSS 变量，只能用小写字母、数字和连字符", () => {
    expect(() => readShapes(JSON.stringify([{ name: "2bad" }]), "x/shapes.json")).toThrow(/name 不对/);
  });

  it("不是数组、不是 JSON 都说清楚是哪个文件", () => {
    expect(() => readShapes("{}", "皮肤/shapes.json")).toThrow("皮肤/shapes.json 应该是一个数组");
    expect(() => readShapes("{", "皮肤/shapes.json")).toThrow("皮肤/shapes.json 不是合法的 JSON");
  });
});
