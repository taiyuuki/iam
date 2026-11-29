import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ENGINE_VERSION,
  FALLBACK_SKIN,
  listSkins,
  loadSkin,
  MAX_TRANSITION_MS,
  missingModule,
  resolveSettings,
  rewriteAssets,
  validate,
  type SkinSetting,
} from "./skin";

const MANIFEST = {
  name: "demo",
  title: "演示",
  version: "0.1.0",
  engine: ENGINE_VERSION,
  window: { width: 400, minHeight: 200, maxHeight: 500 },
  surfaces: { main: { template: "main.html", style: "main.css" } },
};
const TEMPLATE = '<div class="panel" data-hit><launcher-input /><result-list /></div>';

/** 用一份假的文件表代替网络请求：键是相对站点根目录的路径 */
function serve(files: Record<string, string>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      return url in files ? new Response(files[url], { status: 200 }) : new Response("not found", { status: 404 });
    }),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("rewriteAssets", () => {
  const base = "/skins/demo/";

  it("模板和样式里写的相对路径，改成相对皮肤目录的", () => {
    expect(rewriteAssets('url("assets/a.png")', base)).toBe('url("/skins/demo/assets/a.png")');
    expect(rewriteAssets("url( assets/a.png )", base)).toBe("url(/skins/demo/assets/a.png)");
    expect(rewriteAssets('src="assets/a.png"', base)).toBe('src="/skins/demo/assets/a.png"');
    expect(rewriteAssets("href='b.css'", base)).toBe("href='/skins/demo/b.css'");
  });

  it("data:、http(s):、井号开头的和以 / 开头的路径原样保留", () => {
    const kept = [
      'url("data:image/png;base64,AAAA")',
      "url(https://example.com/a.png)",
      'url("#gradient")',
      'url("/absolute/a.png")',
      'src="https://example.com/a.js"',
      'src="/absolute/a.png"',
    ];
    for (const text of kept) expect(rewriteAssets(text, base)).toBe(text);
  });

  it("不碰 data-src 这类自己起的属性", () => {
    expect(rewriteAssets('data-src="assets/a.png"', base)).toBe('data-src="assets/a.png"');
  });
});

describe("validate（skin.json）", () => {
  it("合法的清单通过，没写的可选项补上默认值", () => {
    expect(validate(MANIFEST, "demo")).toEqual({
      ...MANIFEST,
      window: { ...MANIFEST.window, placement: "top", topRatio: 22 },
      resultLimit: 8,
      transitions: { enter: 0, leave: 0 },
      settings: [],
    });
  });

  it("范围设置项没写 min、max、step、default 时：0 到 1，默认取最小值", () => {
    const manifest = validate({ ...MANIFEST, settings: [{ key: "opacity", label: "不透明度", type: "range" }] }, "demo");
    expect(manifest.settings).toEqual([{ key: "opacity", label: "不透明度", type: "range", default: 0, min: 0, max: 1, step: 0.01 }]);
  });

  it("新字段写了就按写的来", () => {
    const manifest = validate(
      {
        ...MANIFEST,
        window: { ...MANIFEST.window, placement: "cursor" },
        resultLimit: 5,
        transitions: { enter: 120, leave: 100 },
        settings: [
          { key: "accent", label: "强调色", type: "color", default: "#7cb2ff" },
          { key: "blur", label: "模糊", type: "range", min: 0, max: 20, default: 8, step: 2 },
        ],
      },
      "demo",
    );
    expect(manifest.window.placement).toBe("cursor");
    expect(manifest.resultLimit).toBe(5);
    expect(manifest.transitions).toEqual({ enter: 120, leave: 100 });
    expect(manifest.settings).toEqual([
      { key: "accent", label: "强调色", type: "color", default: "#7cb2ff" },
      { key: "blur", label: "模糊", type: "range", min: 0, max: 20, default: 8, step: 2 },
    ]);
  });

  it("没写标题就用名字，没写版本就是 0", () => {
    const { title, version, ...rest } = MANIFEST;
    expect(validate(rest, "demo")).toMatchObject({ title: "demo", version: "0" });
  });

  it.each([
    ["不是对象", null, "内容不是 JSON 对象"],
    ["engine 对不上", { ...MANIFEST, engine: ENGINE_VERSION + 1 }, `engine 是 ${ENGINE_VERSION + 1}，这个程序需要 ${ENGINE_VERSION}`],
    ["缺 window", { ...MANIFEST, window: undefined }, "缺 window"],
    ["宽度不是正数", { ...MANIFEST, window: { width: 0, minHeight: 1, maxHeight: 2 } }, "window.width 应该是正数"],
    ["最小高度比最大高度还大", { ...MANIFEST, window: { width: 400, minHeight: 300, maxHeight: 200 } }, "window.minHeight 比 maxHeight 还大"],
    ["缺 surfaces.main", { ...MANIFEST, surfaces: {} }, "缺 surfaces.main"],
    ["入口文件不是文件名", { ...MANIFEST, surfaces: { main: { template: 1, style: "a.css" } } }, "surfaces.main.template / style 应该是文件名"],
    ["摆放方式不认识", { ...MANIFEST, window: { ...MANIFEST.window, placement: "bottom" } }, "window.placement 只能是 top、center、cursor"],
    ["topRatio 超出范围", { ...MANIFEST, window: { ...MANIFEST.window, topRatio: 150 } }, "window.topRatio 应该是 0 到 100 之间的数"],
    ["结果条数不是整数", { ...MANIFEST, resultLimit: 2.5 }, "resultLimit 应该是 1 到 50 的整数"],
    ["动画时间超了", { ...MANIFEST, transitions: { enter: 100, leave: 9999 } }, `transitions.leave 应该是 0 到 ${MAX_TRANSITION_MS} 之间的毫秒数`],
    ["settings 不是数组", { ...MANIFEST, settings: {} }, "settings 应该是数组"],
    [
      "设置的 key 不合法",
      { ...MANIFEST, settings: [{ key: "Accent Color", label: "强调色", type: "color", default: "#fff" }] },
      "settings[0].key 只能用小写字母、数字和连字符，并以字母开头（它会成为 CSS 变量 --skin-<key>）",
    ],
    ["设置的 type 不认识", { ...MANIFEST, settings: [{ key: "accent", label: "强调色", type: "font" }] }, "settings[0].type 只能是 color 或 range"],
    ["范围的 min 比 max 大", { ...MANIFEST, settings: [{ key: "opacity", label: "不透明度", type: "range", min: 1, max: 0 }] }, "settings[0].min 应该是小于 max 的数"],
    [
      "范围的默认值超出范围",
      { ...MANIFEST, settings: [{ key: "opacity", label: "不透明度", type: "range", min: 0, max: 1, default: 2 }] },
      "settings[0].default 应该是 min 和 max 之间的数",
    ],
    [
      "设置的 key 重复",
      {
        ...MANIFEST,
        settings: [
          { key: "accent", label: "强调色", type: "color", default: "#fff" },
          { key: "accent", label: "另一个", type: "color", default: "#000" },
        ],
      },
      "settings 里有重复的 key：accent",
    ],
  ])("%s：报出原因", (_label, raw, reason) => {
    expect(() => validate(raw, "demo")).toThrow(`皮肤 demo 的 skin.json 不对：${reason}`);
  });
});

describe("resolveSettings（清单里的默认值 + 用户改过的值）", () => {
  const settings: SkinSetting[] = [
    { key: "accent", label: "强调色", type: "color", default: "#7cb2ff" },
    { key: "opacity", label: "不透明度", type: "range", default: 0.78, min: 0.3, max: 1, step: 0.01 },
  ];
  const defaults = { accent: "#7cb2ff", opacity: 0.78 };

  it("没改过的都是默认值", () => {
    expect(resolveSettings(settings)).toEqual(defaults);
    expect(resolveSettings(settings, {})).toEqual(defaults);
    expect(resolveSettings(settings, null)).toEqual(defaults);
  });

  it("改过的用改过的值", () => {
    expect(resolveSettings(settings, { accent: "#ff5a5f", opacity: 0.5 })).toEqual({ accent: "#ff5a5f", opacity: 0.5 });
  });

  it("配置是手写的，值不对的那一项退回默认值", () => {
    expect(resolveSettings(settings, { accent: "   " })).toEqual(defaults);
    expect(resolveSettings(settings, { opacity: 2 })).toEqual(defaults);
    expect(resolveSettings(settings, { opacity: 0.2 })).toEqual(defaults);
    expect(resolveSettings(settings, { opacity: "0.5" })).toEqual(defaults);
  });

  it("配置里的值不是对象，就全用默认值", () => {
    expect(resolveSettings(settings, "oops")).toEqual(defaults);
  });
});

describe("missingModule", () => {
  it("两个必填的模块都放了就是 null", () => {
    expect(missingModule(TEMPLATE)).toBeNull();
    expect(missingModule("<launcher-input></launcher-input><result-list></result-list>")).toBeNull();
  });

  it("按顺序报出缺的第一个", () => {
    expect(missingModule("<div></div>")).toBe("<launcher-input>");
    expect(missingModule("<div><result-list /></div>")).toBe("<launcher-input>");
    expect(missingModule("<div><launcher-input /></div>")).toBe("<result-list>");
  });

  it("名字前面带上别的字母不算", () => {
    expect(missingModule("<div><x-launcher-input /><result-list /></div>")).toBe("<launcher-input>");
  });
});

describe("listSkins", () => {
  it("默认皮肤排第一；清单不对的皮肤跳过；不是字符串的条目不理", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    serve({
      "/skins/index.json": '["b", "default", "broken", 42]',
      "/skins/b/skin.json": JSON.stringify({ ...MANIFEST, name: "b" }),
      "/skins/default/skin.json": JSON.stringify({ ...MANIFEST, name: "default" }),
      "/skins/broken/skin.json": JSON.stringify({ ...MANIFEST, engine: 99 }),
    });
    const manifests = await listSkins();
    expect(manifests.map((manifest) => manifest.name)).toEqual(["default", "b"]);
    expect(console.warn).toHaveBeenCalledWith("皮肤 broken 用不了：皮肤 broken 的 skin.json 不对：engine 是 99，这个程序需要 1");
  });

  it("index.json 不是数组就报错", async () => {
    serve({ "/skins/index.json": "{}" });
    await expect(listSkins()).rejects.toThrow("skins/index.json 应该是皮肤名字的数组");
  });
});

describe("loadSkin", () => {
  it("读进清单、模板、样式，资源路径改成相对皮肤目录的", async () => {
    serve({
      "/skins/demo/skin.json": JSON.stringify(MANIFEST),
      "/skins/demo/main.html": TEMPLATE.replace('class="panel"', 'style="background: url(assets/a.png)"'),
      "/skins/demo/main.css": ".panel { background: url(assets/a.png); }",
    });
    const skin = await loadSkin("demo");
    expect(skin.name).toBe("demo");
    expect(skin.title).toBe("演示");
    expect(skin.manifest.window.width).toBe(400);
    // 模板里的 url() 没加引号，改写之后也不加
    expect(skin.template).toContain("url(/skins/demo/assets/a.png)");
    expect(skin.css).toBe(".panel { background: url(/skins/demo/assets/a.png); }");
  });

  it.each([
    ["没有输入框", "<div><result-list /></div>", "<launcher-input>"],
    ["没有结果列表", "<div><launcher-input /></div>", "<result-list>"],
  ])("模板%s就加载不了", async (_label, template, tag) => {
    serve({ "/skins/demo/skin.json": JSON.stringify(MANIFEST), "/skins/demo/main.html": template, "/skins/demo/main.css": "" });
    await expect(loadSkin("demo")).rejects.toThrow(`皮肤 demo 的模板里没有 ${tag}`);
  });

  it("文件读不到就加载不了", async () => {
    serve({ "/skins/demo/skin.json": JSON.stringify(MANIFEST) });
    await expect(loadSkin("demo")).rejects.toThrow("HTTP 404");
  });
});

describe("后备皮肤", () => {
  it("写在代码里，不带任何外部文件，两个必填的模块都有", () => {
    expect(missingModule(FALLBACK_SKIN.template)).toBeNull();
    expect(FALLBACK_SKIN.css).not.toMatch(/url\(/);
  });

  it("能通过清单校验", () => {
    expect(validate(FALLBACK_SKIN.manifest, "fallback")).toEqual(FALLBACK_SKIN.manifest);
  });
});

describe("内置皮肤（public/skins）", () => {
  // 这几个 glob 在跑测试之前就替我们把文件读好了，不用碰 node 的接口。
  // 拿到的是模块对象，内容在 default 上：JSON 已经解析好，模板和样式（?raw）是原文
  const index = import.meta.glob<{ default: string[] }>("../../public/skins/index.json", { eager: true });
  const manifests = import.meta.glob<{ default: Record<string, unknown> }>("../../public/skins/*/skin.json", { eager: true });
  const texts = import.meta.glob<{ default: string }>("../../public/skins/*/*.{html,css}", { eager: true, query: "?raw" });
  const assets = Object.keys(import.meta.glob("../../public/skins/*/assets/*"));
  const names = index["../../public/skins/index.json"].default;

  /** 模板或样式里引用的、相对皮肤目录的路径 */
  function referenced(text: string, name: string): string[] {
    const base = `/skins/${name}`;
    return [...rewriteAssets(text, `${base}/`).matchAll(new RegExp(`${base}[^"')\\s]+`, "g"))].map((match) => match[0].slice(base.length));
  }

  it("index.json 里列着默认皮肤", () => {
    expect(names).toContain("default");
  });

  it.each(names)("%s：清单、必填模块、引用的资源都没问题", (name) => {
    const dir = `../../public/skins/${name}/`;
    const manifest = validate(manifests[`${dir}skin.json`].default, name);
    for (const file of [manifest.surfaces.main.template, manifest.surfaces.main.style]) {
      const text = texts[dir + file]?.default;
      expect(text, `${name} 缺文件 ${file}`).toBeTypeOf("string");
      if (file === manifest.surfaces.main.template) expect(missingModule(text)).toBeNull();
      for (const path of referenced(text, name)) {
        expect(assets, `${name} 的 ${file} 引用了不存在的 ${path}`).toContain(`../../public/skins/${name}${path}`);
      }
    }
  });
});
