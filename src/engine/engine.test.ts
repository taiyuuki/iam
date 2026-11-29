// @vitest-environment happy-dom
/**
 * 引擎的集成测试：用假的 bridge 把皮肤真的挂到 DOM 里，从外面打字、按键，看它的反应。
 *
 * happy-dom 没有布局，量出来的高度都是 0。所以和几何有关的部分（窗口尺寸、命中掩码）这里只验证“调了、参数对”，
 * 真实的布局靠两个平台的冒烟测试。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import type { Bridge, LauncherConfig, SkinFiles } from "./bridge";
import { createEngine, type Engine } from "./index";
import { decodeBase64, ENGINE_VERSION } from "./skin";

const MANIFEST = {
  title: "演示",
  version: "0.1.0",
  engine: ENGINE_VERSION,
  window: { width: 400, minHeight: 200, maxHeight: 500 },
  surfaces: { main: { template: "main.html", style: "main.css" } },
};

/** 每套皮肤的根元素上有一个 .mark，写着皮肤的名字：测试靠它认出现在挂的是哪一套 */
const template = (name: string) =>
  `<div class="panel" data-hit><span class="mark">${name}</span><launcher-input placeholder="搜" /><result-list /></div>`;

/** 一套皮肤的清单和两个文件。manifest 给了就整个用它 */
function skin(
  name: string,
  options: { template?: string; css?: string; width?: number; manifest?: Record<string, unknown> } = {},
): Record<string, string> {
  const manifest = options.manifest ?? { ...MANIFEST, name, title: name, window: { ...MANIFEST.window, width: options.width ?? 400 } };
  return {
    [`/skins/${name}/skin.json`]: JSON.stringify(manifest),
    [`/skins/${name}/main.html`]: options.template ?? template(name),
    [`/skins/${name}/main.css`]: options.css ?? `.panel-${name} { color: black; }`,
  };
}

/** 用一份假的文件表代替网络请求。skins/index.json 按表里有哪些皮肤自动生成 */
function serve(files: Record<string, string>) {
  const names = Object.keys(files).flatMap((path) => /^\/skins\/([^/]+)\/skin\.json$/.exec(path)?.slice(1) ?? []);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/skins/index.json") return new Response(JSON.stringify(names), { status: 200 });
      return url in files ? new Response(files[url], { status: 200 }) : new Response("not found", { status: 404 });
    }),
  );
}

/**
 * 假的 bridge：每次调用记一行，方便断言“引擎让 Rust 做了什么”。
 * external 是 Rust 那边手上的外部皮肤：皮肤名 -> 文件（内容是 base64）
 */
function fakeBridge(config: LauncherConfig, external: Record<string, SkinFiles["files"]> = {}, devSkin: string | null = null) {
  const calls: string[] = [];
  const handlers: { show: (_at: number) => void; hide: () => void; skinChanged: (_name: string) => void } = {
    show: () => {},
    hide: () => {},
       skinChanged: () => {},
  };
  const bridge: Bridge = {
    log: async (message) => void calls.push(`log: ${message}`),
    getHotkey: async () => "Alt+Space",
    getConfig: async () => config,
    setSkin: async (name) => void calls.push(`setSkin: ${name}`),
    skinDev: async () => devSkin,
    listExternalSkins: async () => Object.keys(external).map((name) => ({ name, dir: `/skins/${name}` })),
    readExternalSkinManifest: async (name) => {
      const manifest = external[name]?.find((file) => file.path === "skin.json");
      if (!manifest) throw new Error(`外部皮肤里没有 ${name}`);
      return new TextDecoder().decode(decodeBase64(manifest.data));
    },
    readExternalSkin: async (name) => {
      if (!external[name]) throw new Error(`外部皮肤里没有 ${name}`);
      return { name, dir: `/skins/${name}`, files: external[name] };
    },
    setPanelPlacement: async ({ placement, topRatio }) => void calls.push(`setPanelPlacement: ${placement} ${topRatio}`),
    setPanelSize: async (width, height) => void calls.push(`setPanelSize: ${width}x${height}`),
    centerPanel: async () => void calls.push("centerPanel"),
    setHitMask: async (width, height) => void calls.push(`setHitMask: ${width}x${height}`),
    hide: async () => void calls.push("hide"),
    openUrl: async (url) => void calls.push(`openUrl: ${url}`),
    copyText: async (text) => void calls.push(`copyText: ${text}`),
    quit: async () => void calls.push("quit"),
    onShow: async (handler) => {
      handlers.show = handler;
      return () => {};
    },
    onHide: async (handler) => {
      handlers.hide = handler;
      return () => {};
    },
    onSkinChanged: async (handler) => {
      handlers.skinChanged = handler;
      return () => {};
    },
  };
  return {
    bridge,
    calls,
    show: () => handlers.show(Date.now()),
    hide: () => handlers.hide(),
    /** Rust 那边发现一套皮肤的文件被改了 */
    skinChanged: (name: string) => handlers.skinChanged(name),
  };
}

/** 等手头的异步操作都做完 */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

let engine: Engine | null = null;
let container: HTMLElement;

/** 起一个引擎：默认有 default、demo、wide 三套内置皮肤（按这个顺序列出来），配置里用的是 demo */
async function start(
  config: LauncherConfig = { skin: "demo" },
  files: Record<string, string> = skin("demo"),
  external: Record<string, SkinFiles["files"]> = {},
  devSkin: string | null = null,
) {
  serve({ ...skin("default"), ...files, ...skin("wide", { width: 640 }) });
  container = document.createElement("div");
  document.body.append(container);
  const fake = fakeBridge(config, external, devSkin);
  engine = createEngine({ container, bridge: fake.bridge });
  await engine.start();
  await flush();
  return fake;
}

const current = (): Engine => {
  if (!engine) throw new Error("引擎还没启动");
  return engine;
};
const input = () => container.querySelector<HTMLInputElement>(".launcher-input") ?? null;
const mark = () => container.querySelector(".mark")?.textContent ?? null;
const titles = () => [...container.querySelectorAll(".result-item-title")].map((element) => element.textContent);
const styles = () => [...document.head.querySelectorAll("style")].map((element) => element.textContent);

/** 往搜索框里打字 */
function type(text: string) {
  const element = input();
  if (!element) throw new Error("面板里没有搜索框");
  element.value = text;
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

/** 按一个键。modifiers 是同时按着的修饰键 */
function press(key: string, modifiers: KeyboardEventInit = {}) {
  window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers }));
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  engine?.dispose();
  engine = null;
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("engine", () => {
  it("start：把配置里的皮肤挂到容器里，告诉窗口该多大", async () => {
    const fake = await start();
    expect(mark()).toBe("demo");
    expect(input()?.placeholder).toBe("搜");
    expect(container.style.getPropertyValue("--launcher-width")).toBe("400px");
    // happy-dom 没有布局，量出来的高度是 0，所以窗口取的是 minHeight
    expect(fake.calls).toContain("setPanelSize: 400x200");
    expect(fake.calls).toContain("setHitMask: 400x200");
    expect(fake.calls).toContain("log: ready：皮肤 demo，快捷键 Alt+Space");
  });

  it("刚启动时列出全部命令，面板不显示", async () => {
    await start();
    expect(titles()).toEqual(["切换皮肤：default", "切换皮肤：demo", "切换皮肤：wide", "退出 iAm"]);
    expect(current().launcher.visible).toBe(false);
  });

  it("面板唤出后显示着，焦点在搜索框里", async () => {
    const fake = await start();
    fake.show();
    await nextTick();
    expect(current().launcher.visible).toBe(true);
    expect(document.activeElement).toBe(input());
    await vi.waitFor(() => expect(fake.calls.some((call) => call.startsWith("log: shown："))).toBe(true));
  });

  it("打字即筛选：状态、列表、日志都跟着变", async () => {
    const fake = await start();
    fake.show();
    type("12*34");
    await nextTick();
    expect(current().launcher.query).toBe("12*34");
    expect(titles()).toEqual(["= 408"]);
    expect(fake.calls).toContain("log: list: 0 | = 408");

    type("skin");
    await nextTick();
    expect(titles()).toEqual(["切换皮肤：default", "切换皮肤：demo", "切换皮肤：wide"]);
  });

  it("面板没显示的时候键盘不起作用", async () => {
    await start();
    press("ArrowDown");
    await nextTick();
    expect(current().launcher.selectedIndex).toBe(0);
    press("Escape");
    await flush();
    expect(current().launcher.visible).toBe(false);
  });

  it("方向键选择，回车执行：执行完收起面板、清空输入", async () => {
    const fake = await start();
    fake.show();
    type("skin");
    await nextTick();
    press("ArrowDown");
    await nextTick();
    expect(current().launcher.selectedIndex).toBe(1);
    expect(container.querySelectorAll(".result-item")[1].hasAttribute("data-selected")).toBe(true);

    type("12*34");
    await nextTick();
    press("Enter");
    await flush();
    expect(fake.calls).toContain("copyText: 408");
    expect(fake.calls).toContain("hide");
    expect(current().launcher.query).toBe("");
  });

  it("Esc 收起面板", async () => {
    const fake = await start();
    fake.show();
    press("Escape");
    await flush();
    expect(fake.calls).toContain("hide");
  });

  it("收起的事件来了之后：不显示、清空输入、搜索框失焦", async () => {
    const fake = await start();
    fake.show();
    type("skin");
    await nextTick();
    fake.hide();
    await nextTick();
    expect(current().launcher.visible).toBe(false);
    expect(current().launcher.query).toBe("");
    // 输入清掉了，列表回到全部命令
    expect(titles()).toHaveLength(4);
    expect(document.activeElement).not.toBe(input());
  });

  it("换一套皮肤：旧的卸掉，窗口尺寸和宽度变量跟着变，重新摆放", async () => {
    const fake = await start();
    await current().useSkin("wide");
    expect(mark()).toBe("wide");
    expect(container.style.getPropertyValue("--launcher-width")).toBe("640px");
    expect(fake.calls).toContain("setPanelSize: 640x200");
    expect(fake.calls).toContain("centerPanel");
    expect(fake.calls).toContain("setSkin: wide");
    expect(fake.calls).toContain("log: skin：wide");
    // 旧皮肤的样式表要拿走
    expect(styles()).toContain(".panel-wide { color: black; }");
    expect(styles()).not.toContain(".panel-demo { color: black; }");
  });

  it("回车执行“切换皮肤”：换肤之后面板留在原地", async () => {
    const fake = await start();
    fake.show();
    type("wide");
    await nextTick();
    press("Enter");
    await flush();
    expect(mark()).toBe("wide");
    expect(fake.calls).not.toContain("hide");
    expect(current().launcher.query).toBe("");
  });

  it("想要的皮肤加载不了：退回默认皮肤，配置也改回去", async () => {
    const fake = await start({ skin: "missing" });
    expect(mark()).toBe("default");
    expect(fake.calls).toContain("log: 皮肤 missing 加载不了：/skins/missing/skin.json：HTTP 404");
    expect(fake.calls).toContain("log: skin：default");
    expect(fake.calls).toContain("setSkin: default");
  });

  it.each([
    // 标签没闭合 Vue 在运行时是容忍的，皮肤照样能挂上；表达式写错才是编译器会报的错
    ["表达式有语法错误", "<div><launcher-input /><result-list />{{ item.title + }}</div>", "模板有问题"],
    // 根元素不止一个时窗口高度没法定，这是引擎自己拦的
    ["有两个根元素", "<div><launcher-input /></div><div><result-list /></div>", "模板必须有且只有一个根元素"],
  ])("皮肤的模板%s：退回默认皮肤", async (_label, template, reason) => {
    const fake = await start({ skin: "broken" }, skin("broken", { template }));
    expect(mark()).toBe("default");
    expect(fake.calls.some((call) => call.startsWith(`log: 皮肤 broken 用不了：皮肤 broken 的${reason}`))).toBe(true);
    expect(container.children).toHaveLength(1);
    expect(fake.calls).toContain("log: skin：default");
  });

  it("默认皮肤也挂不上：退回写在代码里的后备皮肤", async () => {
    // 两套皮肤的模块都齐（能读进来），但表达式写错，挂载时才失败
    const broken = "<div><launcher-input /><result-list />{{ a + }}</div>";
    const fake = await start({ skin: "broken" }, { ...skin("broken", { template: broken }), ...skin("default", { template: broken }) });
    expect(container.querySelector(".fallback")).not.toBeNull();
    expect(fake.calls.some((call) => call.startsWith("log: 皮肤 broken 用不了："))).toBe(true);
    expect(fake.calls.some((call) => call.startsWith("log: 皮肤 default 用不了："))).toBe(true);
    expect(fake.calls).toContain("log: skin：fallback");
    expect(fake.calls).toContain("setSkin: default");
  });

  it("默认皮肤也加载不了：退回写在代码里的后备皮肤", async () => {
    const fake = await start(
      { skin: "broken" },
      { ...skin("broken", { template: "<div>没有模块</div>" }), ...skin("default", { template: "<div>没有模块</div>" }) },
    );
    expect(container.querySelector(".fallback")).not.toBeNull();
    expect(input()?.placeholder).toBe("默认皮肤出了问题，现在用的是后备皮肤");
    expect(fake.calls).toContain("log: 默认皮肤也加载不了：皮肤 default 的模板里没有 <launcher-input>");
    expect(fake.calls).toContain("log: skin：fallback");
    expect(fake.calls).toContain("setSkin: default");
  });

  it("同一个页面里两个引擎互不干扰", async () => {
    const fakeA = await start();
    const other = document.createElement("div");
    document.body.append(other);
    const fakeB = fakeBridge({ skin: "demo" });
    const engineB = createEngine({ container: other, bridge: fakeB.bridge });
    try {
      await engineB.start();
      await flush();

      fakeA.show();
      type("12*34");
      await nextTick();
      press("Enter");
      await flush();

      expect(current().launcher.query).toBe("");
      expect(fakeA.calls).toContain("copyText: 408");
      // B 没有被唤出过：状态没变，也没执行任何东西
      expect(engineB.launcher.query).toBe("");
      expect(engineB.launcher.visible).toBe(false);
      expect(fakeB.calls).not.toContain("hide");
      expect(other.querySelector<HTMLInputElement>(".launcher-input")?.value).toBe("");
    } finally {
      engineB.dispose();
      other.remove();
    }
  });

  it("dispose：卸掉皮肤、拿走样式表，不再处理按键", async () => {
    const fake = await start();
    fake.show();
    type("12*34");
    await nextTick();
    // 唤出时有一行日志是下一帧才写的，等它落定再记基线
    await vi.waitFor(() => expect(fake.calls.some((call) => call.startsWith("log: shown："))).toBe(true));
    const before = fake.calls.length;

    current().dispose();
    engine = null;
    expect(container.children).toHaveLength(0);
    expect(styles()).not.toContain(".panel-demo { color: black; }");

    press("Enter");
    await flush();
    expect(fake.calls).toHaveLength(before);
  });

  it("面板显示着的时候，皮肤的根元素上带 data-visible", async () => {
    const fake = await start();
    const root = container.firstElementChild;
    if (!root) throw new Error("皮肤没有挂上");
    expect(root.hasAttribute("data-visible")).toBe(false);
    fake.show();
    await nextTick();
    expect(root.hasAttribute("data-visible")).toBe(true);
    fake.hide();
    await nextTick();
    expect(root.hasAttribute("data-visible")).toBe(false);
  });

  describe("设置项", () => {
    const tuned = {
      ...MANIFEST,
      name: "tuned",
      title: "tuned",
      window: MANIFEST.window,
      settings: [
        { key: "accent", label: "强调色", type: "color", default: "#7cb2ff" },
        { key: "opacity", label: "不透明度", type: "range", default: 0.78, min: 0.3, max: 1 },
      ],
    };

    it("清单里的默认值写成 CSS 变量，也放在 launcher.settings 上", async () => {
      await start({ skin: "tuned" }, skin("tuned", { manifest: tuned }));
      expect(container.style.getPropertyValue("--skin-accent")).toBe("#7cb2ff");
      expect(container.style.getPropertyValue("--skin-opacity")).toBe("0.78");
      expect(current().launcher.settings).toEqual({ accent: "#7cb2ff", opacity: 0.78 });
    });

    it("配置里改过的用改过的值；换到没有设置项的皮肤，变量要拿走", async () => {
      await start({ skin: "tuned", skinSettings: { tuned: { accent: "#ff5a5f", opacity: 0.5 } } }, skin("tuned", { manifest: tuned }));
      expect(container.style.getPropertyValue("--skin-accent")).toBe("#ff5a5f");
      expect(container.style.getPropertyValue("--skin-opacity")).toBe("0.5");
      expect(current().launcher.settings).toEqual({ accent: "#ff5a5f", opacity: 0.5 });

      await current().useSkin("demo");
      expect(container.style.getPropertyValue("--skin-accent")).toBe("");
      expect(current().launcher.settings).toEqual({});
    });
  });

  it("resultLimit：皮肤可以少列几条", async () => {
    const few = { ...MANIFEST, name: "few", title: "few", window: MANIFEST.window, resultLimit: 2 };
    await start({ skin: "few" }, skin("few", { manifest: few }));
    expect(titles()).toHaveLength(2);
    type("skin");
    await nextTick();
    expect(titles()).toEqual(["切换皮肤：default", "切换皮肤：few"]);
  });

  it("按类型的插槽：皮肤可以只给某一种结果换样子", async () => {
    const typed =
      '<div class="panel" data-hit><launcher-input /><result-list><template #item-calc="{ item }"><span class="big">{{ item.title }}</span></template></result-list></div>';
    await start({ skin: "typed" }, skin("typed", { template: typed }));

    type("12*34");
    await nextTick();
    const calc = container.querySelector<HTMLElement>(".result-item");
    expect(calc?.dataset.type).toBe("calc");
    expect(calc?.querySelector(".big")?.textContent).toBe("= 408");
    expect(calc?.querySelector(".result-item-title")).toBeNull();

    // 别的类型还是引擎自带的样子
    type("example.com");
    await nextTick();
    const url = container.querySelector<HTMLElement>(".result-item");
    expect(url?.dataset.type).toBe("url");
    expect(url?.querySelector(".result-item-title")?.textContent).toBe("example.com");
  });

  it("摆放方式跟着皮肤走，交给 Rust", async () => {
    const centered = {
      ...MANIFEST,
      name: "centered",
      title: "centered",
      window: { ...MANIFEST.window, placement: "center", topRatio: 40 },
    };
    const fake = await start({ skin: "centered" }, skin("centered", { manifest: centered }));
    const placed = () => fake.calls.filter((call) => call === "centerPanel").length;
    expect(fake.calls).toContain("setPanelPlacement: center 40");
    // 第一次挂皮肤，宽度从 0 变成 400，所以摆放了一次
    expect(placed()).toBe(1);

    // 面板藏着的时候只换了摆放方式：不用重新摆放，唤出的时候自然会摆
    await current().useSkin("demo");
    expect(fake.calls).toContain("setPanelPlacement: top 22");
    expect(placed()).toBe(1);

    // 面板显示着的时候换了摆放方式：要马上重新摆放
    fake.show();
    await nextTick();
    await current().useSkin("centered");
    expect(placed()).toBe(2);
  });

  it("launcher.platform 是当前的系统", async () => {
    vi.stubGlobal("navigator", { platform: "Win32", userAgent: "" });
    await start();
    expect(current().launcher.platform).toBe("windows");
  });

  describe("皮肤体检", () => {
    const strip = (): string => document.querySelector("[data-skin-issues]")?.textContent ?? "";
    const UNCLOSED = '<div class="panel" data-hit><span class="mark">demo</span><launcher-input /><result-list /><span v-if="a">文字</div>';
    const BROKEN = "<div><launcher-input /><result-list />{{ a + }}</div>";

    it("标签没闭合：记一条警告。平时用的皮肤只记日志，不在面板上显示", async () => {
      const fake = await start({ skin: "demo" }, skin("demo", { template: UNCLOSED }));
      expect(fake.calls).toContain("log: 皮肤问题 [warning]：标签配不上：第 1 行的 <span> 没有闭合，到第 1 行的 </div> 就被截断了。Vue 不会报错，但渲染出来的多半和你想要的不一样");
      expect(strip()).toBe("");
    });

    it("开发皮肤时，警告显示在面板底部", async () => {
      await start({ skin: "demo" }, skin("demo", { template: UNCLOSED }), {}, "demo");
      expect(strip()).toContain("皮肤「demo」有问题：");
      expect(strip()).toContain("⚠ 标签配不上：");
    });

    it("皮肤用不了：错误一直显示着，直到换到一套能用的", async () => {
      await start({ skin: "broken" }, skin("broken", { template: BROKEN }));
      expect(strip()).toContain("✖ 皮肤 broken 用不了：");
      await current().useSkin("wide");
      expect(strip()).toBe("");
    });

    it("热重载改坏了：面板上说明原因，改好了提示消失", async () => {
      const fake = await start({ skin: "demo" }, skin("demo"), {}, "demo");
      serve({ ...skin("default"), ...skin("demo", { template: BROKEN }), ...skin("wide", { width: 640 }) });
      fake.skinChanged("demo");
      await flush();
      expect(strip()).toContain("重新加载不了");

      serve({ ...skin("default"), ...skin("demo", { template: template("demo-v2") }), ...skin("wide", { width: 640 }) });
      fake.skinChanged("demo");
      await flush();
      expect(mark()).toBe("demo-v2");
      expect(strip()).toBe("");
    });

    it("问题没变就不重复打日志", async () => {
      const fake = await start({ skin: "demo" }, skin("demo", { template: UNCLOSED }));
      const before = fake.calls.filter((call) => call.startsWith("log: 皮肤问题")).length;
      expect(before).toBe(1);
      fake.show();
      type("skin");
      await nextTick();
      expect(fake.calls.filter((call) => call.startsWith("log: 皮肤问题")).length).toBe(before);
    });
  });

  it("Cmd/Ctrl+Shift+H 切换命中区叠加；面板没显示时按键不管用", async () => {
    const fake = await start();
    fake.show();
    press("h", { ctrlKey: true, shiftKey: true });
    await nextTick();
    expect(document.querySelector("canvas[data-hit-overlay]")).not.toBeNull();
    expect(fake.calls).toContain("log: 命中区叠加：开。绿色是点击由面板接收的地方，其余穿透；黄框是搜索框和结果项");

    press("h", { ctrlKey: true, shiftKey: true });
    await nextTick();
    expect(document.querySelector("canvas[data-hit-overlay]")).toBeNull();

    fake.hide();
    await nextTick();
    press("h", { metaKey: true, shiftKey: true });
    await nextTick();
    expect(document.querySelector("canvas[data-hit-overlay]")).toBeNull();
  });

  it("外部皮肤：能挂上，引用的图片是 blob 地址，换走之后释放", async () => {
    const base64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
    const external = {
      hello: [
        { path: "skin.json", data: base64(JSON.stringify({ ...MANIFEST, name: "hello", title: "你好" })) },
        { path: "main.html", data: base64('<div class="panel" data-hit><img class="logo" src="logo.svg" alt="" /><launcher-input /><result-list /></div>') },
        { path: "main.css", data: base64(".panel .logo { width: 20px; }") },
        { path: "logo.svg", data: base64("<svg/>") },
      ],
    };
    const create = vi.spyOn(URL, "createObjectURL");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const fake = await start({ skin: "hello" }, skin("demo"), external);

    expect(container.querySelector("img.logo")?.getAttribute("src")).toBe(create.mock.results[0].value);
    // 外部皮肤也出现在“切换皮肤”的命令里
    expect(titles()).toEqual(["切换皮肤：default", "切换皮肤：demo", "切换皮肤：wide", "切换皮肤：你好", "退出 iAm"]);
    expect(fake.calls).toContain("setSkin: hello");

    await current().useSkin("demo");
    expect(container.querySelector("img.logo")).toBeNull();
    expect(revoke).toHaveBeenCalledWith(create.mock.results[0].value);
  });

  it("外部皮肤挂不上：一样退回内置的默认皮肤，它读进来的资源也放掉", async () => {
    const base64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const fake = await start(
      { skin: "broken" },
      skin("demo"),
      {
        broken: [
          { path: "skin.json", data: base64(JSON.stringify({ ...MANIFEST, name: "broken" })) },
          { path: "main.html", data: base64("<div><launcher-input /><result-list />{{ a + }}</div>") },
          { path: "main.css", data: base64(".panel {}") },
          { path: "logo.svg", data: base64("<svg/>") },
        ],
      },
    );
    expect(mark()).toBe("default");
    expect(fake.calls.some((call) => call.startsWith("log: 皮肤 broken 用不了："))).toBe(true);
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  describe("热重载", () => {
    /** 把磁盘上的文件换成另一套内容 */
    const filesOnDisk = (demo: Record<string, string>) => serve({ ...skin("default"), ...demo, ...skin("wide", { width: 640 }) });

    it("正在用的皮肤变了就重新读进来挂上，输入和选中的那一项留着", async () => {
      const fake = await start();
      fake.show();
      type("skin");
      await nextTick();
      press("ArrowDown");
      await nextTick();
      expect(current().launcher.selectedIndex).toBe(1);

      filesOnDisk(skin("demo", { template: template("demo-v2") }));
      fake.skinChanged("demo");
      await flush();

      expect(mark()).toBe("demo-v2");
      expect(current().launcher.query).toBe("skin");
      expect(current().launcher.selectedIndex).toBe(1);
      expect(fake.calls.some((call) => call.startsWith("log: reload：皮肤 demo 用了"))).toBe(true);
    });

    it("别的皮肤变了不管", async () => {
      const fake = await start();
      filesOnDisk(skin("demo", { template: template("demo-v2") }));
      fake.skinChanged("wide");
      await flush();
      expect(mark()).toBe("demo");
      expect(fake.calls.some((call) => call.startsWith("log: reload"))).toBe(false);
    });

    it("改到一半的模板挂不上：面板还是原来那套，改好了再换", async () => {
      const fake = await start();
      filesOnDisk(skin("demo", { template: "<div><launcher-input /><result-list />{{ a + }}</div>" }));
      fake.skinChanged("demo");
      await flush();
      expect(mark()).toBe("demo");
      expect(container.children).toHaveLength(1);
      expect(fake.calls.some((call) => call.startsWith("log: 皮肤 demo 重新加载不了："))).toBe(true);

      filesOnDisk(skin("demo", { template: template("demo-v3") }));
      fake.skinChanged("demo");
      await flush();
      expect(mark()).toBe("demo-v3");
    });

    it("清单写坏了：读不进来，原来那套还挂着", async () => {
      const fake = await start();
      filesOnDisk(skin("demo", { manifest: { ...MANIFEST, engine: 99 } }));
      fake.skinChanged("demo");
      await flush();
      expect(mark()).toBe("demo");
      expect(fake.calls.some((call) => call.includes("重新加载不了"))).toBe(true);
    });
  });
});
