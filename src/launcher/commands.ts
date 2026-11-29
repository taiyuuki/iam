/**
 * 输入一段文字，得到一组可以执行的结果。
 *
 * 这一层只负责“算出结果”，不和窗口、系统打交道：打开链接、写剪贴板这些动作都从 LauncherActions 进来。
 * 真正的应用索引、插件系统都还没有，现在能搜到的是：切换皮肤、网页搜索、算式、链接、退出。
 */

import { evaluate, formatNumber, looksLikeArithmetic } from "./calculator";

export interface LauncherActions {
  hotkey: string;
  hide(): Promise<void>;
  openUrl(url: string): Promise<void>;
  copyText(text: string): Promise<void>;
  quit(): Promise<void>;
  /** 所有可用的皮肤 */
  skins(): Array<{ name: string; title: string }>;
  useSkin(name: string): Promise<void>;
}

export interface LauncherItem {
  id: string;
  /** 结果的类型，比如 command、calc、url、search。皮肤可以按类型给结果换一种样子（#item-calc 这样的插槽） */
  type: string;
  title: string;
  subtitle?: string;
  /** 图标：一个字或者符号 */
  icon?: string;
  /** 图标是图片的时候（比如应用的图标） */
  iconUrl?: string;
  /** 右侧的一行提示 */
  hint?: string;
  /** 除了标题之外还能被搜到的词 */
  keywords?: string[];
  /** 执行之后不隐藏面板，比如切换皮肤 */
  keepOpen?: boolean;
  run(): void | Promise<void>;
}

/** 结果默认最多列这么多项，皮肤要保证这么多项放得下。皮肤可以在自己的清单里改（resultLimit） */
export const DEFAULT_RESULT_LIMIT = 8;

const SEARCH_ENGINES = [
  { key: "g", names: ["google"], title: "Google", icon: "G", prefix: "https://www.google.com/search?q=" },
  { key: "b", names: ["bing"], title: "Bing", icon: "b", prefix: "https://www.bing.com/search?q=" },
  { key: "gh", names: ["github"], title: "GitHub", icon: "", prefix: "https://github.com/search?q=" },
  { key: "w", names: ["wiki"], title: "维基百科", icon: "W", prefix: "https://zh.wikipedia.org/w/index.php?search=" },
];

/** 输入一段文字，得到一组结果，最多 limit 条（没有输入时列出的命令也一样受限：皮肤得保证放得下） */
export function search(query: string, actions: LauncherActions, limit = DEFAULT_RESULT_LIMIT): LauncherItem[] {
  const text = query.trim();
  const items = text ? [...instantItems(text, actions), ...matchedItems(text, actions)] : staticItems(actions);
  return items.slice(0, limit);
}

/** 看一眼输入就能确定的结果：算式、链接、“g 关键词”这样的网页搜索 */
function instantItems(text: string, actions: LauncherActions): LauncherItem[] {
  if (looksLikeArithmetic(text)) {
    const value = evaluate(text);
    if (value !== null) {
      const result = formatNumber(value);
      return [
        {
          id: "calculator",
          type: "calc",
          title: `= ${result}`,
          subtitle: "回车把结果复制到剪贴板",
          icon: "=",
          keywords: ["calc", "计算器"],
          run: () => actions.copyText(result),
        },
      ];
    }
  }

  const url = asUrl(text);
  if (url) {
    return [{ id: "url", type: "url", title: text, subtitle: "打开链接", icon: "↗", run: () => actions.openUrl(url) }];
  }

  const [head, ...tail] = text.split(/\s+/);
  const engine = SEARCH_ENGINES.find((candidate) => [candidate.key, ...candidate.names].includes(head.toLowerCase()));
  const keyword = tail.join(" ").trim();
  if (engine && keyword) {
    return [
      {
        id: `search:${engine.title}`,
        type: "search",
        title: keyword,
        subtitle: `在 ${engine.title} 里搜索`,
        icon: engine.icon,
        run: () => actions.openUrl(engine.prefix + encodeURIComponent(keyword)),
      },
    ];
  }

  return [];
}

/** 顶级域名得以字母开头，这样“3.14”不会被当成网址 */
function asUrl(text: string): string | null {
  if (/^https?:\/\/\S+$/i.test(text)) return text;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(text) && /\.[a-z][\w-]*(:\d+)?(\/\S*)?$/i.test(text)) {
    return `https://${text}`;
  }
  return null;
}

/** 不输入任何东西时列出来的命令 */
function staticItems(actions: LauncherActions): LauncherItem[] {
  return [
    ...actions.skins().map((skin) => ({
      id: `skin:${skin.name}`,
      type: "command",
      title: `切换皮肤：${skin.title}`,
      subtitle: skin.name,
      icon: "◐",
      keywords: ["skin", "皮肤", skin.name, skin.title],
      keepOpen: true,
      run: () => actions.useSkin(skin.name),
    })),
    {
      id: "quit",
      type: "command",
      title: "退出 iAm",
      icon: "⏻",
      keywords: ["quit", "exit", "退出"],
      run: () => actions.quit(),
    },
  ];
}

function matchedItems(text: string, actions: LauncherActions): LauncherItem[] {
  return staticItems(actions)
    .map((item) => ({ item, score: matchScore(text, item.title, ...(item.keywords ?? [])) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.item);
}

/** 匹配程度：0 表示不匹配，越大越靠前 */
function matchScore(query: string, ...fields: string[]): number {
  const needle = query.toLowerCase();
  let best = 0;
  for (const field of fields) {
    const haystack = field.toLowerCase();
    if (haystack === needle) return 100;
    if (haystack.startsWith(needle)) best = Math.max(best, 80);
    else if (haystack.includes(needle)) best = Math.max(best, 60);
    else if (isSubsequence(needle, haystack)) best = Math.max(best, 20);
  }
  return best;
}

/** 按顺序出现就算，不要求连续 */
function isSubsequence(needle: string, haystack: string): boolean {
  let found = 0;
  for (const char of haystack) {
    if (char === needle[found]) found++;
  }
  return found === needle.length;
}
