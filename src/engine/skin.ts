/**
 * 皮肤包：一个目录，里面有三样东西。
 *   skin.json   清单：名字、面向的引擎版本、窗口尺寸、每个界面的入口文件
 *   main.html   “主面板”的模板。它是一个 Vue 模板，用 <launcher-input>、<result-list> 放置功能模块
 *   main.css    这个界面的样式
 * 图片等资源放在同一个目录里，模板和样式用相对路径引用。
 *
 * 现在皮肤都打包在前端资源的 skins/ 目录下，skins/index.json 列出所有皮肤的名字。
 */

export const ENGINE_VERSION = 1;
export const DEFAULT_SKIN = "default";

/** 皮肤目录的基址 */
const SKINS_URL = "/skins/";

export interface SkinWindow {
  /** 面板窗口的宽度（逻辑像素）。高度由内容决定，夹在 minHeight 和 maxHeight 之间 */
  width: number;
  minHeight: number;
  maxHeight: number;
}

export interface SkinManifest {
  name: string;
  title: string;
  version: string;
  engine: number;
  author?: string;
  window: SkinWindow;
  /** data-hit 元素的图片 alpha 达到多少才算“实体”，默认 0.5 */
  hitThreshold?: number;
  /** 每个界面（surface）的入口文件，路径相对皮肤目录 */
  surfaces: {
    main: {
      template: string;
      style: string;
    };
  };
}

export interface Skin {
  name: string;
  title: string;
  manifest: SkinManifest;
  template: string;
  css: string;
}

/** 模板里必须放的功能模块：没有它们，面板就没法输入、没法选结果 */
const REQUIRED_MODULES = [
  { tag: "<launcher-input>", pattern: /<launcher-input[\s/>]/i },
  { tag: "<result-list>", pattern: /<result-list[\s/>]/i },
];

/** 模板里缺的那个必填模块；都放了就返回 null */
export function missingModule(template: string): string | null {
  return REQUIRED_MODULES.find((module) => !module.pattern.test(template))?.tag ?? null;
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}：HTTP ${response.status}`);
  return response.text();
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function validate(raw: unknown, name: string): SkinManifest {
  // 写成函数声明，TypeScript 才知道调用它之后后面的代码不会执行
  function fail(why: string): never {
    throw new Error(`皮肤 ${name} 的 skin.json 不对：${why}`);
  }

  if (typeof raw !== "object" || raw === null) fail("内容不是 JSON 对象");
  const manifest = raw as Partial<SkinManifest>;
  if (manifest.engine !== ENGINE_VERSION) fail(`engine 是 ${String(manifest.engine)}，这个程序需要 ${ENGINE_VERSION}`);

  const bounds = manifest.window;
  if (!bounds) fail("缺 window");
  for (const key of ["width", "minHeight", "maxHeight"] as const) {
    const value = bounds[key];
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) fail(`window.${key} 应该是正数`);
  }
  if (bounds.minHeight > bounds.maxHeight) fail("window.minHeight 比 maxHeight 还大");

  const main = manifest.surfaces?.main;
  if (!main) fail("缺 surfaces.main");
  if (typeof main.template !== "string" || typeof main.style !== "string") fail("surfaces.main.template / style 应该是文件名");

  return {
    name,
    title: typeof manifest.title === "string" && manifest.title ? manifest.title : name,
    version: typeof manifest.version === "string" ? manifest.version : "0",
    engine: ENGINE_VERSION,
    author: manifest.author,
    window: bounds,
    hitThreshold: manifest.hitThreshold,
    surfaces: { main: { template: main.template, style: main.style } },
  };
}

export async function loadManifest(name: string): Promise<SkinManifest> {
  return validate(JSON.parse(await fetchText(`${SKINS_URL}${name}/skin.json`)), name);
}

/** 所有可用的皮肤。内置的默认皮肤排在最前面 */
export async function listSkins(): Promise<SkinManifest[]> {
  const names: unknown = JSON.parse(await fetchText(`${SKINS_URL}index.json`));
  if (!Array.isArray(names)) throw new Error("skins/index.json 应该是皮肤名字的数组");

  const manifests = await Promise.all(
    names.filter((name): name is string => typeof name === "string").map(async (name) => {
      try {
        return await loadManifest(name);
      } catch (error) {
        console.warn(`皮肤 ${name} 用不了：${describe(error)}`);
        return null;
      }
    }),
  );
  return manifests
    .filter((manifest): manifest is SkinManifest => manifest !== null)
    .sort((a, b) => Number(b.name === DEFAULT_SKIN) - Number(a.name === DEFAULT_SKIN));
}

/** 把皮肤读进来：清单、模板、样式。模板语法对不对要等渲染的时候才知道 */
export async function loadSkin(name: string): Promise<Skin> {
  const manifest = await loadManifest(name);
  const base = `${SKINS_URL}${name}/`;

  const [template, css] = await Promise.all([
    fetchText(base + manifest.surfaces.main.template),
    fetchText(base + manifest.surfaces.main.style),
  ]);
  const missing = missingModule(template);
  if (missing) throw new Error(`皮肤 ${name} 的模板里没有 ${missing}`);

  return { name, title: manifest.title, manifest, template: rewriteAssets(template, base), css: rewriteAssets(css, base) };
}

/**
 * 模板和样式最后是拼进主页面的，所以皮肤里写的相对路径（url(assets/x.png)、src="assets/x.png"）
 * 要改成相对皮肤目录的绝对路径。data:、http(s): 和以 / 开头的路径原样保留。
 */
export function rewriteAssets(text: string, base: string): string {
  const isExternal = (path: string) => /^(data:|https?:|#|\/)/.test(path);
  const prefixed = (path: string, quote: string) => (isExternal(path) ? `${quote}${path}${quote}` : `${quote}${base}${path}${quote}`);

  return text
    .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (_match, quote: string, path: string) => `url(${prefixed(path.trim(), quote)})`)
    .replace(/(?<![:@\w-])(src|href)(\s*=\s*)(['"])([^'"]+)\3/g, (match, attribute: string, equals: string, quote: string, path: string) =>
      isExternal(path) ? match : `${attribute}${equals}${prefixed(path, quote)}`,
    );
}

/**
 * 后备皮肤：连默认皮肤都加载不了、或者渲染不了的时候用。它直接写在代码里，没有任何图片和外部文件，
 * 所以只要程序本身能跑，它就一定能显示出来，面板不至于变成一个看不见的窗口。
 */
export const FALLBACK_SKIN: Skin = {
  name: "fallback",
  title: "内置后备皮肤",
  manifest: {
    name: "fallback",
    title: "内置后备皮肤",
    version: "0",
    engine: ENGINE_VERSION,
    window: { width: 480, minHeight: 180, maxHeight: 540 },
    surfaces: { main: { template: "", style: "" } },
  },
  template: `<div class="fallback" data-hit><launcher-input placeholder="默认皮肤出了问题，现在用的是后备皮肤" /><result-list /></div>`,
  css: `
.fallback {
  box-sizing: border-box;
  padding: 18px 20px;
  border-radius: 16px;
  background: rgb(30 33 42 / 0.96);
  color: #eef1f8;
  font: 14px/1.4 system-ui, -apple-system, "PingFang SC", sans-serif;
}
.fallback .launcher-input {
  margin-bottom: 10px;
  font-size: 17px;
}
.fallback .result-item {
  padding: 7px 10px;
  border-radius: 8px;
}
.fallback .result-item[data-selected] {
  background: rgb(255 255 255 / 0.14);
}
.fallback .result-empty {
  padding: 8px 10px;
}
`,
};
