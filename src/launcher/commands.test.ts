import { describe, expect, it, vi } from "vitest";
import { search, type LauncherActions, type LauncherItem } from "./commands";

const SKINS = [
  { name: "default", title: "默认皮肤" },
  { name: "split", title: "分体 · 浅色" },
];

/** 假的动作：记下每次调用，好断言“回车之后发生了什么” */
function fakeActions(skins = SKINS) {
  const opened: string[] = [];
  const copied: string[] = [];
  const used: string[] = [];
  const hidden = vi.fn();
  const actions: LauncherActions = {
    hotkey: "Alt+Space",
    skins: () => skins,
    hide: async () => {
      hidden();
    },
    openUrl: async (url) => {
      opened.push(url);
    },
    copyText: async (text) => {
      copied.push(text);
    },
    quit: async () => {},
    useSkin: async (name) => {
      used.push(name);
    },
  };
  return { actions, opened, copied, used, hidden };
}

const titles = (items: LauncherItem[]) => items.map((item) => item.title);

describe("search", () => {
  it("没有输入时列出切换皮肤和退出", () => {
    const { actions } = fakeActions();
    const expected = ["切换皮肤：默认皮肤", "切换皮肤：分体 · 浅色", "退出 iAm"];
    expect(titles(search("", actions))).toEqual(expected);
    expect(titles(search("   ", actions))).toEqual(expected);
  });

  it("切换皮肤的命令执行后留在原地，其余的执行完收起面板", () => {
    const items = search("", fakeActions().actions);
    expect(items.map((item) => item.keepOpen ?? false)).toEqual([true, true, false]);
  });

  it("算式：结果只有一项，回车把结果复制到剪贴板", async () => {
    const { actions, copied } = fakeActions();
    const [item, ...others] = search("12*34", actions);
    expect(others).toEqual([]);
    expect(item).toMatchObject({ id: "calculator", title: "= 408" });
    await item.run();
    expect(copied).toEqual(["408"]);
  });

  it("电话号码和小数既不是算式，也不是网址", () => {
    const { actions } = fakeActions();
    expect(search("13800138000", actions)).toEqual([]);
    expect(search("3.14", actions)).toEqual([]);
  });

  it("网址：没写协议的补上 https://", async () => {
    const { actions, opened } = fakeActions();
    const [item, ...others] = search("example.com", actions);
    expect(others).toEqual([]);
    expect(item).toMatchObject({ id: "url", title: "example.com" });
    await item.run();
    expect(opened).toEqual(["https://example.com"]);
    await search("http://a.b/path", actions)[0].run();
    expect(opened).toEqual(["https://example.com", "http://a.b/path"]);
  });

  it("网页搜索：<引擎关键字> <关键词>，各引擎都能用，关键字不分大小写", async () => {
    const { actions, opened } = fakeActions();
    const wiki = "https://zh.wikipedia.org/w/index.php?search=%E5%9C%9F%E6%98%9F";
    const cases: Array<[string, string, string]> = [
      ["g tauri", "Google", "https://www.google.com/search?q=tauri"],
      ["G Tauri", "Google", "https://www.google.com/search?q=Tauri"],
      ["bing tauri", "Bing", "https://www.bing.com/search?q=tauri"],
      ["gh vue", "GitHub", "https://github.com/search?q=vue"],
      ["github vue", "GitHub", "https://github.com/search?q=vue"],
      ["w 土星", "维基百科", wiki],
      ["wiki 土星", "维基百科", wiki],
      ["g 关键 词", "Google", "https://www.google.com/search?q=%E5%85%B3%E9%94%AE%20%E8%AF%8D"],
    ];
    for (const [query, engine, url] of cases) {
      const [item, ...others] = search(query, actions);
      expect(others, query).toEqual([]);
      expect(item.subtitle, query).toBe(`在 ${engine} 里搜索`);
      await item.run();
      expect(opened.pop(), query).toBe(url);
    }
  });

  it("只写引擎关键字、没有关键词时不搜索", () => {
    expect(search("g", fakeActions().actions)).toEqual([]);
  });

  it("别的输入按标题和关键词匹配命令", () => {
    const { actions } = fakeActions();
    const both = ["切换皮肤：默认皮肤", "切换皮肤：分体 · 浅色"];
    expect(titles(search("skin", actions))).toEqual(both);
    expect(titles(search("皮肤", actions))).toEqual(both);
    expect(titles(search("def", actions))).toEqual(["切换皮肤：默认皮肤"]);
    expect(titles(search("exit", actions))).toEqual(["退出 iAm"]);
    expect(search("zzzz", actions)).toEqual([]);
  });

  it("匹配得越准越靠前：完全匹配 > 开头 > 中间 > 按顺序出现", () => {
    const { actions } = fakeActions([
      { name: "abc", title: "甲" },
      { name: "acb", title: "乙" },
      { name: "xacx", title: "丙" },
      { name: "cxa", title: "丁" },
    ]);
    // acb 开头就是 ac；xacx 的中间是 ac；abc 里 a、c 按顺序出现；cxa 里 a 在 c 后面，不算
    expect(titles(search("ac", actions))).toEqual(["切换皮肤：乙", "切换皮肤：丙", "切换皮肤：甲"]);
  });

  it("最多列 8 条，没有输入时列出的命令也一样（皮肤得保证放得下）", () => {
    const { actions } = fakeActions(
      Array.from({ length: 12 }, (_, index) => ({ name: `s${index}`, title: `皮肤${index}` })),
    );
    expect(search("", actions)).toHaveLength(8);
    expect(search("皮肤", actions)).toHaveLength(8);
  });

  it("条数上限可以由调用方定", () => {
    const { actions } = fakeActions(
      Array.from({ length: 12 }, (_, index) => ({ name: `s${index}`, title: `皮肤${index}` })),
    );
    expect(search("", actions, 3).map((item) => item.title)).toEqual(["切换皮肤：皮肤0", "切换皮肤：皮肤1", "切换皮肤：皮肤2"]);
    expect(search("皮肤", actions, 3)).toHaveLength(3);
  });

  it("每条结果都带着类型，皮肤可以按类型给它们换样子", async () => {
    const { actions } = fakeActions();
    const typeOf = (query: string) => search(query, actions).map((item) => item.type);
    expect(typeOf("12*34")).toEqual(["calc"]);
    expect(typeOf("example.com")).toEqual(["url"]);
    expect(typeOf("g tauri")).toEqual(["search"]);
    expect(typeOf("")).toEqual(["command", "command", "command"]);
  });

  it("切换皮肤的命令只换皮肤，自己不收起面板（收不收起由引擎按 keepOpen 决定）", async () => {
    const { actions, used, hidden } = fakeActions();
    const [skin] = search("def", actions);
    await skin.run();
    expect(used).toEqual(["default"]);
    expect(hidden).not.toHaveBeenCalled();
  });
});
