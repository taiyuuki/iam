/**
 * 皮肤包：一个目录，里面有三样东西。
 *   skin.json   清单：名字、面向的引擎版本、窗口的尺寸和摆放、设置项、每个界面的入口文件
 *   main.html   “主面板”的模板。它是一个 Vue 模板，用 <launcher-input>、<result-list> 放置功能模块
 *   main.css    这个界面的样式
 * 图片等资源放在同一个目录里，模板和样式用相对路径引用。
 *
 * 现在皮肤都打包在前端资源的 skins/ 目录下，skins/index.json 列出所有皮肤的名字。
 */

import { DEFAULT_RESULT_LIMIT } from "../launcher/commands";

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
