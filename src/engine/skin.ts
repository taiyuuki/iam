/**
 * 皮肤包：一个目录，里面有三样东西。
 *   skin.json   清单：名字、面向的引擎版本、窗口的尺寸和摆放、设置项、每个界面的入口文件
 *   main.html   “主面板”的模板。它是一个 Vue 模板，用 <launcher-input>、<result-list> 放置功能模块
 *   main.css    这个界面的样式。里面的 @import "x.css" 会在读进来的时候展开，所以可以分成几个文件（比如生成的 shapes.css）
 * 图片等资源放在同一个目录里，模板和样式用相对路径引用。
 *
 * 现在皮肤都打包在前端资源的 skins/ 目录下，skins/index.json 列出所有皮肤的名字。
 */

import { DEFAULT_RESULT_LIMIT } from "../launcher/commands";
import type { ExternalSkinInfo, SkinFiles } from "./bridge";

export const ENGINE_VERSION = 1;
export const DEFAULT_SKIN = "default";

/** 出入场动画的时间预算最多这么多毫秒。皮肤不能把面板长时间留在屏幕上 */
export const MAX_TRANSITION_MS = 250;
/** 最多列这么多条结果。再多就得靠滚动，皮肤要自己保证放得下 */
const MAX_RESULT_LIMIT = 50;
/** 没写 window.topRatio 时，面板的上边缘离显示器顶边这么高（百分之几） */
const DEFAULT_TOP_RATIO = 22;

/** 皮肤目录的基址 */
const SKINS_URL = "/skins/";

/** 面板摆在显示器的什么位置 */
export type SkinPlacement = "top" | "center" | "cursor";

export interface SkinWindow {
  /** 面板窗口的宽度（逻辑像素）。高度由内容决定，夹在 minHeight 和 maxHeight 之间 */
  width: number;
  minHeight: number;
  maxHeight: number;
  /** 摆放：top 是上部，center 是正中，cursor 是光标旁边。默认 top */
  placement: SkinPlacement;
  /** placement 是 top 时，面板的上边缘放在显示器高度的百分之几处。默认 22 */
  topRatio: number;
}

/** 皮肤暴露给用户的设置项。值会写成 CSS 变量 --skin-<key>，皮肤里用 var(--skin-<key>) 取 */
export type SkinSetting = SkinColorSetting | SkinRangeSetting;

export interface SkinColorSetting {
  key: string;
  label: string;
  type: "color";
  default: string;
}

export interface SkinRangeSetting {
  key: string;
  label: string;
  type: "range";
  default: number;
  min: number;
  max: number;
  step: number;
}

export type SkinSettingValue = string | number;

/** 出入场动画的时间预算（毫秒）。0 是不做动画 */
export interface SkinTransitions {
  enter: number;
  leave: number;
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
  /** 结果最多列几条。默认 8 */
  resultLimit: number;
  transitions: SkinTransitions;
  settings: SkinSetting[];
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
  /** 不再用这套皮肤的时候调：释放它占着的东西。外部皮肤的图片是 blob URL，不释放就一直留在内存里 */
  dispose?: () => void;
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

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}：HTTP ${response.status}`);
  return response.text();
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 校验清单。没写的可选项在这里补上默认值，所以返回的对象里这些字段一定都有。
 * 有问题就抛出异常，消息里说明是哪里不对。
 */
export function validate(raw: unknown, name: string): SkinManifest {
  // 写成函数声明，TypeScript 才知道调用它之后后面的代码不会执行
  function fail(why: string): never {
    throw new Error(`皮肤 ${name} 的 skin.json 不对：${why}`);
  }

  if (!isRecord(raw)) fail("内容不是 JSON 对象");
  if (raw.engine !== ENGINE_VERSION) fail(`engine 是 ${String(raw.engine)}，这个程序需要 ${ENGINE_VERSION}`);

  const bounds = raw.window;
  if (!isRecord(bounds)) fail("缺 window");
  for (const key of ["width", "minHeight", "maxHeight"] as const) {
    if (!isNumber(bounds[key]) || bounds[key] <= 0) fail(`window.${key} 应该是正数`);
  }
  if ((bounds.minHeight as number) > (bounds.maxHeight as number)) fail("window.minHeight 比 maxHeight 还大");
  const placement = bounds.placement ?? "top";
  if (placement !== "top" && placement !== "center" && placement !== "cursor") fail("window.placement 只能是 top、center、cursor");
  const topRatio = bounds.topRatio ?? DEFAULT_TOP_RATIO;
  if (!isNumber(topRatio) || topRatio < 0 || topRatio > 100) fail("window.topRatio 应该是 0 到 100 之间的数");

  const resultLimit = raw.resultLimit ?? DEFAULT_RESULT_LIMIT;
  if (!isNumber(resultLimit) || !Number.isInteger(resultLimit) || resultLimit < 1 || resultLimit > MAX_RESULT_LIMIT) {
    fail(`resultLimit 应该是 1 到 ${MAX_RESULT_LIMIT} 的整数`);
  }

  const transitions = raw.transitions ?? {};
  if (!isRecord(transitions)) fail("transitions 应该是 { enter, leave }");
  const transition = (key: "enter" | "leave"): number => {
    const value = transitions[key] ?? 0;
    if (!isNumber(value) || value < 0 || value > MAX_TRANSITION_MS) fail(`transitions.${key} 应该是 0 到 ${MAX_TRANSITION_MS} 之间的毫秒数`);
    return value;
  };

  const rawSettings = raw.settings ?? [];
  if (!Array.isArray(rawSettings)) fail("settings 应该是数组");
  const settings = rawSettings.map((setting, index) => validateSetting(setting, index, fail));
  const keys = settings.map((setting) => setting.key);
  const duplicate = keys.find((key, index) => keys.indexOf(key) !== index);
  if (duplicate) fail(`settings 里有重复的 key：${duplicate}`);

  const surfaces = isRecord(raw.surfaces) ? raw.surfaces : {};
  const main = isRecord(surfaces.main) ? surfaces.main : null;
  if (!main) fail("缺 surfaces.main");
  if (typeof main.template !== "string" || typeof main.style !== "string") fail("surfaces.main.template / style 应该是文件名");

  return {
    name,
    title: typeof raw.title === "string" && raw.title ? raw.title : name,
    version: typeof raw.version === "string" ? raw.version : "0",
    engine: ENGINE_VERSION,
    author: typeof raw.author === "string" ? raw.author : undefined,
    window: { width: bounds.width as number, minHeight: bounds.minHeight as number, maxHeight: bounds.maxHeight as number, placement, topRatio },
    hitThreshold: isNumber(raw.hitThreshold) ? raw.hitThreshold : undefined,
    resultLimit,
    transitions: { enter: transition("enter"), leave: transition("leave") },
    settings,
    surfaces: { main: { template: main.template, style: main.style } },
  };
}

function validateSetting(raw: unknown, index: number, fail: (why: string) => never): SkinSetting {
  const at = `settings[${index}]`;
  if (!isRecord(raw)) fail(`${at} 应该是对象`);
  const key = raw.key;
  if (typeof key !== "string" || !/^[a-z][a-z0-9-]*$/.test(key)) {
    fail(`${at}.key 只能用小写字母、数字和连字符，并以字母开头（它会成为 CSS 变量 --skin-<key>）`);
  }
  const label = raw.label;
  if (typeof label !== "string" || !label.trim()) fail(`${at}.label 应该是不为空的文字`);

  if (raw.type === "color") {
    if (typeof raw.default !== "string" || !raw.default.trim()) fail(`${at}.default 应该是颜色值`);
    return { key, label, type: "color", default: raw.default };
  }
  if (raw.type === "range") {
    const min = raw.min ?? 0;
    const max = raw.max ?? 1;
    if (!isNumber(min) || !isNumber(max) || min >= max) fail(`${at}.min 应该是小于 max 的数`);
    // 步长没写就按一百格算
    const step = raw.step ?? (max - min) / 100;
    if (!isNumber(step) || step <= 0) fail(`${at}.step 应该是正数`);
    const fallback = raw.default ?? min;
    if (!isNumber(fallback) || fallback < min || fallback > max) fail(`${at}.default 应该是 min 和 max 之间的数`);
    return { key, label, type: "range", default: fallback, min, max, step };
  }
  fail(`${at}.type 只能是 color 或 range`);
}

/**
 * 皮肤的设置项最终各是多少：清单里的默认值，换上用户在配置里改过的。
 * 配置文件是用户手写的，值不对的那一项（类型不对、超出范围）退回默认值。
 */
export function resolveSettings(settings: SkinSetting[], values?: unknown): Record<string, SkinSettingValue> {
  const resolved: Record<string, SkinSettingValue> = {};
  const given = isRecord(values) ? values : {};
  for (const setting of settings) {
    const value = given[setting.key];
    if (setting.type === "color") {
      resolved[setting.key] = typeof value === "string" && value.trim() ? value : setting.default;
    } else {
      resolved[setting.key] = isNumber(value) && value >= setting.min && value <= setting.max ? value : setting.default;
    }
  }
  return resolved;
}

/** 内置皮肤的名字，写在 skins/index.json 里 */
async function builtinNames(): Promise<string[]> {
  const names: unknown = JSON.parse(await fetchText(`${SKINS_URL}index.json`));
  if (!Array.isArray(names)) throw new Error("skins/index.json 应该是皮肤名字的数组");
  return names.filter((name): name is string => typeof name === "string");
}

async function loadBuiltinManifest(name: string): Promise<SkinManifest> {
  return validate(JSON.parse(await fetchText(`${SKINS_URL}${name}/skin.json`)), name);
}

/** 程序内置的皮肤。清单读不了的跳过，默认皮肤排在最前面 */
export async function listBuiltinSkins(): Promise<SkinManifest[]> {
  const manifests = await Promise.all(
    (await builtinNames()).map(async (name) => {
      try {
        return await loadBuiltinManifest(name);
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

/**
 * 读一份样式，把里面的 @import "x.css" 换成那个文件的内容。
 * 皮肤可以把生成的、或者几段共用的样式单独放一个文件再引进来（比如 shapes.css）。
 *
 * 只认最简单的写法：引号里的相对路径，后面直接跟分号。带媒体查询的、指向外部地址的、以 / 开头的都原样留给浏览器。
 * readFile 读不到就抛出异常；循环引用、绕回自己的那一处按空文件算。
 */
export async function expandImports(file: string, readFile: (path: string) => string | Promise<string>, trail: string[] = []): Promise<string> {
  const css = await readFile(file);
  const ancestors = [...trail, file];
  const pieces: string[] = [];
  let last = 0;
  for (const match of css.matchAll(/@import\s+(?:url\(\s*)?(["'])([^"')]+)\1\s*\)?\s*;/g)) {
    const path = match[2].trim();
    pieces.push(css.slice(last, match.index));
    last = match.index + match[0].length;
    if (/^(data:|https?:|\/)/.test(path)) {
      pieces.push(match[0]);
    } else if (!ancestors.includes(path)) {
      pieces.push(await expandImports(path, readFile, ancestors));
    }
  }
  pieces.push(css.slice(last));
  return pieces.join("");
}

/** 把一套内置皮肤读进来：清单、模板、样式。模板语法对不对要等渲染的时候才知道 */
export async function loadBuiltinSkin(name: string): Promise<Skin> {
  const manifest = await loadBuiltinManifest(name);
  const base = `${SKINS_URL}${name}/`;

  const [template, css] = await Promise.all([
    fetchText(base + manifest.surfaces.main.template),
    expandImports(manifest.surfaces.main.style, (path) => fetchText(base + path)),
  ]);
  const missing = missingModule(template);
  if (missing) throw new Error(`皮肤 ${name} 的模板里没有 ${missing}`);

  return { name, title: manifest.title, manifest, template: rewriteAssets(template, base), css: rewriteAssets(css, base) };
}

/**
 * 模板和样式最后是拼进主页面的，所以皮肤里写的相对路径（url(assets/x.png)、src="assets/x.png"）
 * 要改成能直接用的地址。data:、http(s): 和以 / 开头的路径原样保留。
 *
 * 第二个参数是字符串时，把它接在相对路径的前面（内置皮肤：相对皮肤目录的绝对路径）；
 * 是函数时，由它把相对路径变成地址（外部皮肤：查表换成 blob URL，查不到的原样返回）。
 */
export function rewriteAssets(text: string, base: string | ((path: string) => string)): string {
  const resolve = typeof base === "string" ? (path: string) => base + path : base;
  const isExternal = (path: string) => /^(data:|https?:|#|\/)/.test(path);
  const prefixed = (path: string, quote: string) => (isExternal(path) ? `${quote}${path}${quote}` : `${quote}${resolve(path)}${quote}`);

  return text
    .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (_match, quote: string, path: string) => `url(${prefixed(path.trim(), quote)})`)
    .replace(/(?<![:@\w-])(src|href)(\s*=\s*)(['"])([^'"]+)\3/g, (match, attribute: string, equals: string, quote: string, path: string) =>
      isExternal(path) ? match : `${attribute}${equals}${prefixed(path, quote)}`,
    );
}

// ---- 外部皮肤 ----

/** 读外部皮肤要用的几个 bridge 方法 */
export interface ExternalSkinReader {
  listExternalSkins(): Promise<ExternalSkinInfo[]>;
  readExternalSkinManifest(name: string): Promise<string>;
  readExternalSkin(name: string): Promise<SkinFiles>;
}

/** 皮肤从哪里来。内置的在程序的资源里；外部的在用户自己的目录里，由 Rust 读进来 */
export interface SkinSource {
  /** 所有能用的皮肤。内置的默认皮肤排在最前面；外部皮肤和内置的重名时不用它（内置的 default 是兜底，不能被覆盖坏） */
  listSkins(): Promise<SkinManifest[]>;
  /** 读一套皮肤：清单、模板、样式，资源路径已经改好。读不到就抛出异常 */
  loadSkin(name: string): Promise<Skin>;
  /** 不再用一套皮肤的时候调 */
  release(skin: Skin): void;
}

/** 这些扩展名的文件当作资源，各变成一个 blob URL，浏览器要用的时候自己去取。不在这里面的当作文字 */
const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  svg: "image/svg+xml",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  webm: "video/webm",
  mp4: "video/mp4",
};

function mimeOf(path: string): string | undefined {
  const dot = path.lastIndexOf(".");
  return dot < 0 ? undefined : MIME[path.slice(dot + 1).toLowerCase()];
}

/** 相对路径的写法统一一下：去掉开头的 ./ */
function normalize(path: string): string {
  return path.replace(/^\.\//, "");
}

/** base64 还原成字节 */
export function decodeBase64(data: string): Uint8Array<ArrayBuffer> {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** 列出外部皮肤。列不出来（比如 Rust 那边报错）就当没有；清单不合法的跳过 */
async function listExternal(bridge: ExternalSkinReader): Promise<SkinManifest[]> {
  let infos: ExternalSkinInfo[] = [];
  try {
    infos = await bridge.listExternalSkins();
  } catch (error) {
    console.warn(`列不出外部皮肤：${describe(error)}`);
    return [];
  }
  const manifests = await Promise.all(
    infos.map(async ({ name }) => {
      try {
        return validate(JSON.parse(await bridge.readExternalSkinManifest(name)), name);
      } catch (error) {
        console.warn(`外部皮肤 ${name} 用不了：${describe(error)}`);
        return null;
      }
    }),
  );
  return manifests.filter((manifest): manifest is SkinManifest => manifest !== null);
}

/** 把一套外部皮肤读进来。模板和样式里引用资源的地方，改成资源的 blob URL */
async function loadExternal(info: ExternalSkinInfo, bridge: ExternalSkinReader): Promise<Skin> {
  const { name } = info;
  const { files } = await bridge.readExternalSkin(name);
  const urls: string[] = [];
  // 用完要释放：blob URL 不释放，它指向的内容就一直留在内存里
  const release = (): void => {
    for (const url of urls) URL.revokeObjectURL(url);
    urls.length = 0;
  };

  try {
    const byPath = new Map(files.map((file) => [normalize(file.path), file]));
    const text = (path: string): string => {
      const file = byPath.get(normalize(path));
      if (!file) throw new Error(`皮肤 ${name} 里没有 ${path}`);
      return new TextDecoder().decode(decodeBase64(file.data));
    };
    const urlOf = new Map<string, string>();
    for (const [path, file] of byPath) {
      const type = mimeOf(path);
      if (!type) continue;
      const url = URL.createObjectURL(new Blob([decodeBase64(file.data)], { type }));
      urls.push(url);
      urlOf.set(path, url);
    }

    const manifest = validate(JSON.parse(text("skin.json")), name);
    const rawTemplate = text(manifest.surfaces.main.template);
    const missing = missingModule(rawTemplate);
    if (missing) throw new Error(`皮肤 ${name} 的模板里没有 ${missing}`);
    // 找不到的资源原样留着：它在面板上显示成加载不出来，比悄悄换掉更容易发现
    const resolve = (path: string): string => urlOf.get(normalize(path)) ?? path;
    return {
      name,
      title: manifest.title,
      manifest,
      template: rewriteAssets(rawTemplate, resolve),
      css: rewriteAssets(await expandImports(manifest.surfaces.main.style, text), resolve),
      dispose: release,
    };
  } catch (error) {
    release();
    throw error;
  }
}

export function createSkinSource(bridge: ExternalSkinReader): SkinSource {
  return {
    async listSkins() {
      const [builtin, external] = await Promise.all([listBuiltinSkins(), listExternal(bridge)]);
      const taken = new Set(builtin.map((manifest) => manifest.name));
      const usable = external.filter((manifest) => {
        if (!taken.has(manifest.name)) return true;
        console.warn(`外部皮肤 ${manifest.name} 和内置的皮肤重名，不用它`);
        return false;
      });
      return [...builtin, ...usable];
    },

    async loadSkin(name) {
      const [builtin, external] = await Promise.all([
        builtinNames().catch((): string[] => []),
        bridge.listExternalSkins().catch((): ExternalSkinInfo[] => []),
      ]);
      // 和内置的重名时用内置的
      const info = builtin.includes(name) ? undefined : external.find((skin) => skin.name === name);
      return info ? loadExternal(info, bridge) : loadBuiltinSkin(name);
    },

    release(skin) {
      skin.dispose?.();
    },
  };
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
    window: { width: 480, minHeight: 180, maxHeight: 540, placement: "top", topRatio: DEFAULT_TOP_RATIO },
    resultLimit: DEFAULT_RESULT_LIMIT,
    transitions: { enter: 0, leave: 0 },
    settings: [],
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
