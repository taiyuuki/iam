// 生成皮肤用的异形图，和它的样式。
//
// 用法：node scripts/gen-skin-images.mjs [皮肤目录…]
// 不给目录：public/skins/ 下所有带 shapes.json 的皮肤。
//
// 每套皮肤用自己的 shapes.json 描述形状（怎么写见 src/shape/shape.ts 的 Shape）。这个脚本按描述做两件事：
//   - 画出 PNG：带透明通道，边缘抗锯齿，阴影烘在图里，可以按九宫格拉伸
//   - 生成 shapes.css：九宫格那两行，加上边距、本体大小这些变量。皮肤的主样式里 @import "shapes.css" 就能用，不用手抄数字
//
// 排版、画图、出样式的核心在 src/shape/ 里，是纯函数：命令行和以后的皮肤编辑器共用。
import { deflateSync } from "node:zlib";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { check, css, imageFile, paint } from "../src/shape/shape.ts";
import { encodePng } from "../src/shape/png.ts";

/** 图片的倍率：2 表示图是显示尺寸的 2 倍（Retina） */
export const SCALE = 2;

const deflate = (bytes) => new Uint8Array(deflateSync(Buffer.from(bytes), { level: 9 }));

/** 读一份 shapes.json，写得不对的在这里就拦下来 */
export function readShapes(text, where) {
  let shapes;
  try {
    shapes = JSON.parse(text);
  } catch (error) {
    throw new Error(`${where} 不是合法的 JSON：${error.message}`);
  }
  if (!Array.isArray(shapes) || shapes.length === 0) throw new Error(`${where} 应该是一个数组，每项是一个形状`);
  for (const shape of shapes) {
    if (typeof shape?.name !== "string" || !/^[a-z][a-z0-9-]*$/.test(shape.name)) {
      throw new Error(`${where} 里有形状的 name 不对：只能用小写字母、数字和连字符，并以字母开头（它会成为图片的名字和 CSS 变量 --<名字>-…）`);
    }
  }
  return shapes;
}

/** 按一套皮肤的形状描述算出图片和样式。不碰文件，所以测试也用它 */
export function buildSkin(shapes) {
  const files = shapes.map((shape) => {
    const painted = paint(shape, SCALE);
    return { shape, file: imageFile(shape, SCALE), painted, png: encodePng(painted.width, painted.height, painted.rgba, deflate) };
  });
  return { files, css: css(shapes, SCALE) };
}

function main(dirs) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const builtin = join(root, "public/skins");
  const skins = dirs.length
    ? dirs
    : readdirSync(builtin, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && existsSync(join(builtin, entry.name, "shapes.json")))
        .map((entry) => join("public/skins", entry.name));

  let failed = false;
  for (const dir of skins) {
    const base = isAbsolute(dir) ? dir : join(root, dir);
    const built = buildSkin(readShapes(readFileSync(join(base, "shapes.json"), "utf8"), join(dir, "shapes.json")));

    for (const { shape, file, painted, png } of built.files) {
      const target = join(base, file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, png);
      // 本体中心必须是“本体 alpha”，四个角必须是全透明的：不是的话说明描述写错了（比如边距没给阴影留够）
      const seen = check(shape, painted, SCALE);
      failed ||= !seen.ok;
      console.log(`${seen.ok ? "ok  " : "FAIL"} ${join(dir, file)}：${painted.width / SCALE}x${painted.height / SCALE} 逻辑像素（${painted.width}x${painted.height} 图片像素）`);
      if (!seen.ok) {
        console.log(`     本体中心的 alpha 是 ${seen.center}，应该是 ${Math.round(shape.alpha * 255)}；四角是 [${seen.corners}]，应该都是 0`);
      }
    }

    writeFileSync(join(base, "shapes.css"), built.css);
    console.log(`     样式写到 ${join(dir, "shapes.css")}，皮肤的主样式里写 @import "shapes.css" 就能用`);
  }
  if (failed) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
