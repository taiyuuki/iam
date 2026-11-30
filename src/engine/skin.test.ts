import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error 类型检查不看 scripts 里的 .mjs
import { buildSkin } from "../../scripts/gen-skin-images.mjs";
import type { ExternalSkinInfo, SkinFiles } from "./bridge";
import {
  createSkinSource,
  decodeBase64,
  ENGINE_VERSION,
  expandImports,
  FALLBACK_SKIN,
  listBuiltinSkins,
  loadBuiltinSkin,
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

describe("listBuiltinSkins", () => {
  it("默认皮肤排第一；清单不对的皮肤跳过；不是字符串的条目不理", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    serve({
      "/skins/index.json": '["b", "default", "broken", 42]',
      "/skins/b/skin.json": JSON.stringify({ ...MANIFEST, name: "b" }),
      "/skins/default/skin.json": JSON.stringify({ ...MANIFEST, name: "default" }),
      "/skins/broken/skin.json": JSON.stringify({ ...MANIFEST, engine: 99 }),
    });
    const manifests = await listBuiltinSkins();
    expect(manifests.map((manifest) => manifest.name)).toEqual(["default", "b"]);
    expect(console.warn).toHaveBeenCalledWith("皮肤 broken 用不了：皮肤 broken 的 skin.json 不对：engine 是 99，这个程序需要 1");
  });

  it("index.json 不是数组就报错", async () => {
    serve({ "/skins/index.json": "{}" });
    await expect(listBuiltinSkins()).rejects.toThrow("skins/index.json 应该是皮肤名字的数组");
  });
});

describe("loadBuiltinSkin", () => {
  it("读进清单、模板、样式，资源路径改成相对皮肤目录的", async () => {
    serve({
      "/skins/demo/skin.json": JSON.stringify(MANIFEST),
      "/skins/demo/main.html": TEMPLATE.replace('class="panel"', 'style="background: url(assets/a.png)"'),
      "/skins/demo/main.css": ".panel { background: url(assets/a.png); }",
    });
    const skin = await loadBuiltinSkin("demo");
    expect(skin.name).toBe("demo");
    expect(skin.title).toBe("演示");
    expect(skin.manifest.window.width).toBe(400);
    // 模板里的 url() 没加引号，改写之后也不加
    expect(skin.template).toContain("url(/skins/demo/assets/a.png)");
    expect(skin.css).toBe(".panel { background: url(/skins/demo/assets/a.png); }");
  });

  it("样式里的 @import 展开成那个文件的内容，里面的资源路径也一起改写", async () => {
    serve({
      "/skins/demo/skin.json": JSON.stringify(MANIFEST),
      "/skins/demo/main.html": TEMPLATE,
      "/skins/demo/main.css": '@import "shapes.css";\n.panel { width: 10px; }',
      "/skins/demo/shapes.css": '.panel-bg { border-image: url("assets/panel@2x.png") 184 fill / 92px stretch; }',
    });
    const skin = await loadBuiltinSkin("demo");
    expect(skin.css).toBe(
      '.panel-bg { border-image: url("/skins/demo/assets/panel@2x.png") 184 fill / 92px stretch; }\n.panel { width: 10px; }',
    );
    // 引进来的文件没有：和别的文件一样加载不了
    serve({ "/skins/demo/skin.json": JSON.stringify(MANIFEST), "/skins/demo/main.html": TEMPLATE, "/skins/demo/main.css": '@import "missing.css";' });
    await expect(loadBuiltinSkin("demo")).rejects.toThrow("/skins/demo/missing.css：HTTP 404");
  });

  it.each([
    ["没有输入框", "<div><result-list /></div>", "<launcher-input>"],
    ["没有结果列表", "<div><launcher-input /></div>", "<result-list>"],
  ])("模板%s就加载不了", async (_label, template, tag) => {
    serve({ "/skins/demo/skin.json": JSON.stringify(MANIFEST), "/skins/demo/main.html": template, "/skins/demo/main.css": "" });
    await expect(loadBuiltinSkin("demo")).rejects.toThrow(`皮肤 demo 的模板里没有 ${tag}`);
  });

  it("文件读不到就加载不了", async () => {
    serve({ "/skins/demo/skin.json": JSON.stringify(MANIFEST) });
    await expect(loadBuiltinSkin("demo")).rejects.toThrow("HTTP 404");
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
  const shapeLists = import.meta.glob<{ default: unknown[] }>("../../public/skins/*/shapes.json", { eager: true });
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

  /** 一份样式，加上它 @import 进来的那些文件的内容 */
  function withImports(name: string, file: string, chain: string[] = []): string {
    const text = texts[`../../public/skins/${name}/${file}`]?.default;
    expect(text, `${name} 缺文件 ${file}`).toBeTypeOf("string");
    const imports = [...text.matchAll(/@import\s+(["'])([^"']+)\1\s*;/g)].map((match) => match[2]);
    for (const path of imports) expect(chain, `${name} 的 ${file} 和 ${path} 循环引用`).not.toContain(path);
    return [text, ...imports.map((path) => withImports(name, path, [...chain, file]))].join("\n");
  }

  it.each(names)("%s：清单、必填模块、引用的资源都没问题", (name) => {
    const dir = `../../public/skins/${name}/`;
    const manifest = validate(manifests[`${dir}skin.json`].default, name);
    for (const file of [manifest.surfaces.main.template, manifest.surfaces.main.style]) {
      const text = texts[dir + file]?.default;
      expect(text, `${name} 缺文件 ${file}`).toBeTypeOf("string");
      if (file === manifest.surfaces.main.template) expect(missingModule(text)).toBeNull();
      for (const path of referenced(withImports(name, file), name)) {
        expect(assets, `${name} 的 ${file} 引用了不存在的 ${path}`).toContain(`../../public/skins/${name}${path}`);
      }
    }
  });

  it.each(names)("%s：shapes.css 和重新生成的一致", (name) => {
    const dir = `../../public/skins/${name}/`;
    const described = shapeLists[`${dir}shapes.json`]?.default;
    const generated = texts[`${dir}shapes.css`]?.default;
    // 没有形状的皮肤不用有这两个文件；有其中一个就得有另一个
    expect(described !== undefined).toBe(generated !== undefined);
    if (!described || !generated) return;
    expect(generated).toBe(buildSkin(described).css);
    // 内置皮肤的主样式一定要把它引进来，不然九宫格的样式就没生效
    expect(texts[`${dir}main.css`]?.default).toContain('@import "shapes.css"');
  });
});

describe("外部皮肤（createSkinSource）", () => {
  /** 字符串编成 base64：Rust 交过来的文件内容就是这个样子 */
  const base64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
  const files = (list: Array<[path: string, content: string]>): SkinFiles["files"] =>
    list.map(([path, content]) => ({ path, data: base64(content) }));

  /** 假的 Rust：手上有一堆外部皮肤 */
  function externalSkins(skins: Record<string, SkinFiles["files"]>) {
    const reader = {
      listExternalSkins: async (): Promise<ExternalSkinInfo[]> => Object.keys(skins).map((name) => ({ name, dir: `/skins/${name}` })),
      readExternalSkinManifest: async (name: string) => {
        const manifest = skins[name]?.find((file) => file.path === "skin.json");
        if (!manifest) throw new Error(`外部皮肤里没有 ${name}`);
        return new TextDecoder().decode(decodeBase64(manifest.data));
      },
      readExternalSkin: async (name: string): Promise<SkinFiles> => {
        if (!skins[name]) throw new Error(`外部皮肤里没有 ${name}`);
        return { name, dir: `/skins/${name}`, files: skins[name] };
      },
    };
    return { reader, source: createSkinSource(reader) };
  }

  const HELLO = {
    "skin.json": JSON.stringify({ ...MANIFEST, name: "hello", title: "你好" }),
    "main.html": '<div class="panel" data-hit><img src="logo.svg" /><launcher-input /><result-list /></div>',
    "main.css": '.a { background: url("./assets/bg.png"); }\n.b { background: url("missing.png"); }',
    "logo.svg": "<svg xmlns=\"http://www.w3.org/2000/svg\"/>",
    "assets/bg.png": "\u{fffd}\u{fffd}",
  };

  it("外部皮肤和内置的列在一起，默认皮肤还在最前面；和内置的重名的不用", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    serve({
      "/skins/index.json": '["split", "default"]',
      "/skins/default/skin.json": JSON.stringify(MANIFEST),
      "/skins/split/skin.json": JSON.stringify({ ...MANIFEST, name: "split" }),
    });
    const { source } = externalSkins({
      hello: files([["skin.json", HELLO["skin.json"]]]),
      split: files([["skin.json", JSON.stringify({ ...MANIFEST, name: "split" })]]),
    });
    const names = (await source.listSkins()).map((manifest) => manifest.name);
    expect(names).toEqual(["default", "split", "hello"]);
    expect(console.warn).toHaveBeenCalledWith("外部皮肤 split 和内置的皮肤重名，不用它");
  });

  it("外部皮肤的 @import 也展开：从同一套皮肤里找那个文件", async () => {
    serve({ "/skins/index.json": '["default"]', "/skins/default/skin.json": JSON.stringify(MANIFEST) });
    const create = vi.spyOn(URL, "createObjectURL");
    const { source } = externalSkins({
      shapes: files([
        ["skin.json", JSON.stringify({ ...MANIFEST, name: "shapes", title: "带形状" })],
        ["main.html", TEMPLATE],
        ["main.css", '@import "shapes.css";\n.panel { width: 10px; }'],
        ["shapes.css", ".panel-bg { background: url(\"assets/bg.png\"); }"],
        ["assets/bg.png", "iVBORw0KGgo="],
      ]),
    });
    const skin = await source.loadSkin("shapes");
    expect(skin.css).toBe(`.panel-bg { background: url("${create.mock.results[0].value}"); }\n.panel { width: 10px; }`);
  });

  it("清单不合法的外部皮肤跳过；Rust 那边列不出来就当没有", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    serve({ "/skins/index.json": '["default"]', "/skins/default/skin.json": JSON.stringify(MANIFEST) });
    const { source } = externalSkins({ broken: files([["skin.json", JSON.stringify({ ...MANIFEST, engine: 99 })]]) });
    expect((await source.listSkins()).map((manifest) => manifest.name)).toEqual(["default"]);
    expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/^外部皮肤 broken 用不了：皮肤 broken 的 skin.json 不对/));

    const failing = createSkinSource({
      listExternalSkins: async () => {
        throw new Error("读不了目录");
      },
      readExternalSkinManifest: async () => "",
      readExternalSkin: async () => {
        throw new Error("用不到");
      },
    });
    expect((await failing.listSkins()).map((manifest) => manifest.name)).toEqual(["default"]);
    expect(console.warn).toHaveBeenCalledWith("列不出外部皮肤：读不了目录");
  });

  it("读一套外部皮肤：文字按 UTF-8 解码，图片变成 blob 地址，引用的地方换成它", async () => {
    serve({ "/skins/index.json": '["default"]', "/skins/default/skin.json": JSON.stringify(MANIFEST) });
    const create = vi.spyOn(URL, "createObjectURL");
    const { source } = externalSkins({
      hello: files([
        ["skin.json", HELLO["skin.json"]],
        ["main.html", HELLO["main.html"]],
        ["main.css", HELLO["main.css"]],
        ["logo.svg", HELLO["logo.svg"]],
        ["assets/bg.png", HELLO["assets/bg.png"]],
      ]),
    });
    const skin = await source.loadSkin("hello");
    expect(skin.title).toBe("你好");
    const [logo, background] = create.mock.results.map((result) => result.value);
    expect(
      create.mock.calls.map(([blob]) => {
        return (blob as Blob).type;
      }),
    ).toEqual(["image/svg+xml", "image/png"]);
    expect(skin.template).toContain(`<img src="${logo}" />`);
    expect(skin.css).toContain(`.a { background: url("${background}"); }`);
    // 找不到的资源原样留着，在面板上显示成加载不出来
    expect(skin.css).toContain('.b { background: url("missing.png"); }');

    // 用完之后释放，而且只释放一次
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    source.release(skin);
    source.release(skin);
    expect(revoke.mock.calls).toEqual([[logo], [background]]);
  });

  it("缺文件就读不进来，已经建好的 blob 地址也放掉", async () => {
    serve({ "/skins/index.json": '["default"]', "/skins/default/skin.json": JSON.stringify(MANIFEST) });
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const { source } = externalSkins({ hello: files([["skin.json", HELLO["skin.json"]], ["logo.svg", HELLO["logo.svg"]]]) });
    await expect(source.loadSkin("hello")).rejects.toThrow("皮肤 hello 里没有 main.html");
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  it("和内置的重名时，读到的是内置的那套", async () => {
    serve({
      "/skins/index.json": '["default", "split"]',
      "/skins/default/skin.json": JSON.stringify(MANIFEST),
      "/skins/split/skin.json": JSON.stringify({ ...MANIFEST, name: "split" }),
      "/skins/split/main.html": TEMPLATE,
      "/skins/split/main.css": "",
    });
    const { source } = externalSkins({ split: files([["skin.json", HELLO["skin.json"]]]) });
    const skin = await source.loadSkin("split");
    expect(skin.template).toContain('class="panel" data-hit');
    expect(skin.dispose).toBeUndefined();
  });

  it("decodeBase64：中文和不是文字的字节都能还原", () => {
    expect([...decodeBase64("AP8Q")]).toEqual([0, 255, 16]);
    expect(new TextDecoder().decode(decodeBase64(base64("皮肤")))).toBe("皮肤");
  });

  it("rewriteAssets 也可以用一个函数来解析相对路径", () => {
    const resolved = rewriteAssets('url(assets/a.png) src="b.svg" href="https://x.y/c.css"', (path) => `blob:${path}`);
    expect(resolved).toBe('url(blob:assets/a.png) src="blob:b.svg" href="https://x.y/c.css"');
  });
});

describe("expandImports（样式里的 @import）", () => {
  const files: Record<string, string> = {
    "a.css": '@import "b.css";\n.a {}',
    "b.css": "@import url('c.css');\n.b {}",
    "c.css": ".c {}",
    "twice.css": '@import "c.css";\n@import "c.css";',
    "loop.css": '@import "a.css";\n@import "loop.css";\n@import "c.css";',
    "keep.css": '@import "https://example.com/x.css";\n@import "/abs.css";\n@import "print.css" print;\n@import url(unquoted.css);',
  };
  const read = (path: string): string => {
    if (!(path in files)) throw new Error(`没有 ${path}`);
    return files[path];
  };

  it("一层层展开，写在哪一行就换在哪一行；同一个文件引进两次就出现两次", async () => {
    expect(await expandImports("a.css", read)).toBe(".c {}\n.b {}\n.a {}");
    expect(await expandImports("twice.css", read)).toBe(".c {}\n.c {}");
  });

  it("循环引用：绕回已经读过的文件的那一处按空文件算，别的照常展开", async () => {
    // loop -> a -> b -> c，然后 loop 引自己（空），再引 c
    expect(await expandImports("loop.css", read)).toBe(".c {}\n.b {}\n.a {}\n\n.c {}");
    files["ring.css"] = '@import "b.css";\n.ring {}';
    files["b.css"] = '@import "ring.css";\n.b {}';
    // b 引 ring、ring 引 b：从 b 进去，ring 里的 b 按空文件算（那一行空着，样式不在乎）
    expect(await expandImports("b.css", read)).toBe("\n.ring {}\n.b {}");
  });

  it("外部地址、绝对路径、带媒体查询的、没加引号的：原样留着，交给浏览器", async () => {
    expect(await expandImports("keep.css", read)).toBe(files["keep.css"]);
  });

  it("要的文件没有就抛出异常", async () => {
    files["gone.css"] = '@import "nope.css";';
    await expect(expandImports("gone.css", read)).rejects.toThrow("没有 nope.css");
    await expect(expandImports("nothing.css", read)).rejects.toThrow("没有 nothing.css");
  });
});
