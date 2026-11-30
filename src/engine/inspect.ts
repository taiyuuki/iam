/**
 * 皮肤体检：皮肤挂上之后检查一遍，把写皮肤时容易踩的坑找出来。这里只负责“找出问题、说清楚”，怎么显示由引擎决定。
 *
 * 检查三类东西：
 *   - 不用看布局的：模板的标签配不配对、轮廓图能不能加载、离场动画和清单里的预算对不对得上
 *   - 要看布局的：交互元素有没有伸出轮廓、有没有超出窗口、九宫格的边框是不是比元素还大
 *   - 要在面板藏着的时候看的：皮肤上的动画关不关得掉（引擎要关掉动画、按完全显示的样子量布局）
 * 要看布局的只有在真实的浏览器里才有意义：测试环境没有布局，量出来的尺寸都是 0，这些检查在那里等于没做。
 */

import { bands, imageUrl, loadedAlpha, slices } from "./hitMask";
import type { LeaveVerdict } from "./motion";
import { MAX_TRANSITION_MS, type Skin } from "./skin";

export type IssueLevel = "error" | "warning";

export interface SkinIssue {
  level: IssueLevel;
  message: string;
}

/** 体检要看的东西，都是引擎手上的：窗口多大、皮肤声明的轮廓、离场动画的结论…… */
export interface SkinState {
  /** 窗口的逻辑尺寸 */
  width: number;
  height: number;
  /** 只有 data-hit 元素的那张掩码（见 hitMask 的 HitMasks） */
  regions: Uint8Array;
  /** 加载不了的轮廓图 */
  brokenImages: string[];
  /** 最近一次离场的结论（见 motion 的 LeaveVerdict） */
  leave: LeaveVerdict;
  /** 面板藏着、引擎关动画量布局时没关掉的元素 */
  unfrozen: string[];
}

/** HTML 里可以不写闭合标签的元素 */
const VOID_ELEMENTS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);

/**
 * 模板里配不上对的标签，每一条说明是哪一行、哪个标签。
 *
 * Vue 对没闭合、闭合错了的标签是容忍的，照样能渲染，也不报错；但渲染出来的多半和作者想要的不一样。
 * 返回的是空数组就是都配上了。
 */
export function unbalancedTags(template: string): string[] {
  const problems: string[] = [];
  const stack: Array<{ tag: string; line: number }> = [];
  // 注释里的 <、> 不算，换成空格（保留换行，行号才是对的）
  const source = template.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, " "));
  // 引号里的 > 不算标签结束
  const tagPattern = /<(\/?)([a-zA-Z][\w.:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
  for (const match of source.matchAll(tagPattern)) {
    const [, slash, rawTag, attributes] = match;
    const tag = rawTag.toLowerCase();
    const line = source.slice(0, match.index).split("\n").length;

    if (slash) {
      // 闭合标签和最上面那个开标签对不上时，往下找有没有同名的：有，说明中间那些没闭合；没有，说明这个闭合标签是多的
      const matchIndex = stack.map((open) => open.tag).lastIndexOf(tag);
      if (matchIndex < 0) {
        problems.push(`第 ${line} 行的 </${tag}> 前面没有和它配对的 <${tag}>`);
        continue;
      }
      for (const skipped of stack.slice(matchIndex + 1)) {
        problems.push(`第 ${skipped.line} 行的 <${skipped.tag}> 没有闭合，到第 ${line} 行的 </${tag}> 就被截断了`);
      }
      stack.length = matchIndex;
    } else if (!attributes.trimEnd().endsWith("/") && !VOID_ELEMENTS.has(tag)) {
      stack.push({ tag, line });
    }
  }
  // 到末尾还没闭合的：从最里面的说起（它是最后打开的，多半是漏写的那个）
  for (let index = stack.length - 1; index >= 0; index--) problems.push(`第 ${stack[index].line} 行的 <${stack[index].tag}> 没有闭合`);
  return problems;
}

/**
 * 一个元素矩形里有多大比例（0–100）落在命中区域里。
 * 矩形和窗口没有交集时返回 100：那部分本来就不在窗口里，不算问题。
 */
export function coverage(regions: Uint8Array, width: number, height: number, rect: Rect): number {
  const x0 = Math.max(0, Math.floor(rect.left));
  const x1 = Math.min(width, Math.ceil(rect.right));
  const y0 = Math.max(0, Math.floor(rect.top));
  const y1 = Math.min(height, Math.ceil(rect.bottom));
  if (x1 <= x0 || y1 <= y0) return 100;
  let solid = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) solid += regions[y * width + x];
  }
  return (solid / ((x1 - x0) * (y1 - y0))) * 100;
}

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 元素叫什么：标签名加上类名，比如 div.panel-bg */
export function describe(element: Element): string {
  const classes = element.classList.length ? `.${[...element.classList].join(".")}` : "";
  return element.tagName.toLowerCase() + classes;
}

const rounded = (value: number) => String(Math.round(value));

/** “li.result-item” 或者 “li.result-item（3 个）” */
function withCount(name: string, total: number): string {
  return total > 1 ? `${name}（${total} 个）` : name;
}

/** 几个百分数写成一个范围：都一样就是 “15”，不一样就是 “3–15” */
function span(values: number[]): string {
  const low = Math.min(...values);
  const high = Math.max(...values);
  return low === high ? String(low) : `${low}–${high}`;
}

/**
 * 体检。要看的东西都在 state 里（见 SkinState）。
 * 这里不看图、不等任何东西：调用方要把它和画掩码紧挨着做，两步看到的才是同一帧的布局。
 */
export function inspectSkin(skin: Skin, container: HTMLElement, state: SkinState): SkinIssue[] {
  const { width, height, regions, brokenImages } = state;
  const issues: SkinIssue[] = [];

  for (const problem of unbalancedTags(skin.template)) {
    issues.push({ level: "warning", message: `标签配不上：${problem}。Vue 不会报错，但渲染出来的多半和你想要的不一样` });
  }
  if (brokenImages.length > 0) {
    issues.push({ level: "error", message: `这些轮廓图加载不了，对应的区域改成按矩形算点击了：${[...new Set(brokenImages)].join("、")}` });
  }
  // 离场动画和清单里的预算对不对得上。结论是引擎在面板收起时看动画有没有在放得出的，不是读 CSS 读出来的
  const budget = skin.manifest.transitions.leave;
  if (state.leave === "cut") {
    issues.push({
      level: "warning",
      message: `离场动画没放完面板就收起了：transitions.leave 是 ${budget} 毫秒，动画比它长。把 leave 调大（最多 ${MAX_TRANSITION_MS}），或者把动画改短`,
    });
  } else if (state.leave === "silent") {
    issues.push({
      level: "warning",
      message: `transitions.leave 是 ${budget} 毫秒，但皮肤没有离场动画：面板会原地停 ${budget} 毫秒再消失。要么在 data-visible 去掉时写一段过渡，要么把 leave 设成 0`,
    });
  } else if (state.leave === "undeclared") {
    issues.push({
      level: "warning",
      message: `皮肤有离场动画，但 transitions.leave 是 0：面板直接消失，动画放不出来。把 leave 设成不小于动画的时间（最多 ${MAX_TRANSITION_MS}）`,
    });
  }
  if (state.unfrozen.length > 0) {
    issues.push({
      level: "warning",
      message: `这些元素上的动画关不掉（transition 或 animation 写成了 !important）：面板藏着的时候引擎要关掉动画、按完全显示的样子量布局，它们不配合，窗口尺寸和点击区域可能差一个位移或者缩放：${state.unfrozen.join("、")}`,
    });
  }

  const hits = [...container.querySelectorAll<HTMLElement>("[data-hit]")];
  if (hits.length === 0) {
    issues.push({ level: "warning", message: "皮肤里没有任何 data-hit 元素：除了搜索框和结果，面板上其它地方的点击都会穿过去" });
  }

  // 九宫格：四条的宽度加起来比元素还大，中间那块就被压没了
  for (const element of hits) {
    const style = getComputedStyle(element);
    const url = imageUrl(style.borderImageSource);
    if (!url) continue;
    const image = loadedAlpha(url);
    const rect = element.getBoundingClientRect();
    if (!image || rect.width <= 0 || rect.height <= 0) continue;
    const band = bands(style.borderImageWidth, slices(style.borderImageSlice, image), rect);
    const [top, right, bottom, left] = band;
    if (top + bottom > rect.height + 1) {
      issues.push({ level: "warning", message: `${describe(element)} 比它的九宫格边框还矮：上下两条 ${rounded(top)} + ${rounded(bottom)}，元素只有 ${rounded(rect.height)}，中间的部分被压没了` });
    }
    if (left + right > rect.width + 1) {
      issues.push({ level: "warning", message: `${describe(element)} 比它的九宫格边框还窄：左右两条 ${rounded(left)} + ${rounded(right)}，元素只有 ${rounded(rect.width)}，中间的部分被压没了` });
    }
  }

  // 永远实体的元素（搜索框、结果项）：看得见的地方必须都在轮廓里，不然会出现“看不见但会吃掉点击”的地方。
  // 结果项有很多条，毛病都一样，所以按元素归并了报
  const exposed = new Map<string, number[]>();
  const clipped = new Map<string, number>();
  for (const element of container.querySelectorAll<HTMLElement>("[data-hit-always]")) {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const name = describe(element);
    if (rect.bottom > height + 1 || rect.right > width + 1 || rect.top < -1 || rect.left < -1) {
      clipped.set(name, (clipped.get(name) ?? 0) + 1);
    }
    // 皮肤里一个 data-hit 元素都没有的情况，上面已经单独说过了
    if (hits.length === 0) continue;
    const covered = coverage(regions, width, height, rect);
    if (covered < 98) exposed.set(name, [...(exposed.get(name) ?? []), 100 - Math.round(covered)]);
  }
  for (const [name, percents] of exposed) {
    issues.push({ level: "warning", message: `${withCount(name, percents.length)}有 ${span(percents)}% 不在轮廓里（没有 data-hit 的地方）：那一部分看不见，但点击会被面板吃掉` });
  }
  for (const [name, total] of clipped) {
    issues.push({ level: "warning", message: `${withCount(name, total)}超出了窗口（${width}×${height}）：超出的部分被裁掉了，但按方向键还会选中它。多半是 maxHeight 太小` });
  }

  const root = container.firstElementChild;
  const full = root ? Math.ceil(root.getBoundingClientRect().height) : 0;
  const { maxHeight } = skin.manifest.window;
  if (full > maxHeight + 1) {
    issues.push({ level: "warning", message: `内容高 ${full}，超过了清单里的 maxHeight（${maxHeight}）：下面 ${full - maxHeight} 被裁掉了。把 maxHeight 调大，或者把 resultLimit 调小` });
  }
  return issues;
}
