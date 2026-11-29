/**
 * 引擎：把皮肤、功能模块、启动器的状态和 Rust 那边的窗口接在一起。
 *
 * 启动时读配置里的皮肤名字，把皮肤渲染出来，量出内容的高度，告诉 Rust 窗口该多大，
 * 再按皮肤的布局算出命中掩码交给 Rust。内容变了就重复后两步。
 */

import { watch } from "vue";
import { bridge } from "./bridge";
import { encodeRuns, buildHitMask } from "./hitMask";
import { focusInput, mountSkin, skinRoot } from "./render";
import { DEFAULT_SKIN, FALLBACK_SKIN, listSkins, loadSkin, type Skin } from "./skin";
import { installKeyboard } from "../launcher/keyboard";
import { launcher, setActions, setQuery, setVisible } from "../launcher/state";

let skin: Skin = FALLBACK_SKIN;
/** 上一次告诉 Rust 的窗口尺寸 */
let size = { width: 0, height: 0 };
let relayoutQueued = false;
let resizeObserver: ResizeObserver | null = null;

export async function startLauncher(): Promise<void> {
  installKeyboard();

  await bridge.onShow((pressedAt) => {
    setVisible(true);
    focusInput();
    // 量一下从“快捷键按下”到“这一帧画完”过了多久，顺便记下焦点在不在搜索框里
    requestAnimationFrame(() => {
      const focused = document.activeElement?.classList.contains("launcher-input") ? "在" : "不在";
      void bridge.log(`shown：从快捷键按下到这一帧 ${Date.now() - pressedAt} 毫秒，焦点${focused}搜索框里`);
    });
  });

  await bridge.onHide(() => {
    setVisible(false);
    // 趁面板藏着的时候把输入清掉，内容恢复成默认的样子，下次显示时窗口尺寸不用再变
    setQuery("");
    // 让搜索框失焦。它要是带着焦点等到下次显示，窗口一回来就成第一响应者，
    // 系统会在这时冒出一个输入法提示（macOS 上是个“A”），压在皮肤上；唤出之后再重新聚焦就没有这个提示
    (document.activeElement as HTMLElement | null)?.blur?.();
  });

  const [config, hotkey, manifests] = await Promise.all([bridge.getConfig(), bridge.getHotkey(), listSkins()]);
  setActions({
    hotkey,
    hide: () => bridge.hide(),
    openUrl: (url) => bridge.openUrl(url),
    copyText: (text) => bridge.copyText(text),
    quit: () => bridge.quit(),
    skins: () => manifests.map(({ name, title }) => ({ name, title })),
    useSkin: (name) => useSkin(name),
  });
  setQuery("");

  await useSkin(config.skin);

  // 结果和选中项一变就打一行日志，方便从外面（冒烟测试、终端）看到面板里的状态
  watch(
    () => `${launcher.selectedIndex} | ${launcher.items.map((item) => item.title).join(" | ")}`,
    (summary) => void bridge.log(`list: ${summary}`),
  );

  await bridge.log(`ready：皮肤 ${skin.name}，快捷键 ${hotkey}`);
}

/** 换一套皮肤。想要的那套用不了就退回默认皮肤，默认也不行就退回写在代码里的后备皮肤 */
async function useSkin(name: string): Promise<void> {
  let next: Skin | null = null;
  try {
    next = await loadSkin(name);
  } catch (error) {
    await warn(`皮肤 ${name} 加载不了：${describe(error)}`);
  }
  if (!next && name !== DEFAULT_SKIN) {
    try {
      next = await loadSkin(DEFAULT_SKIN);
    } catch (error) {
      await warn(`默认皮肤也加载不了：${describe(error)}`);
    }
  }

  const chosen = next ?? FALLBACK_SKIN;
  try {
    await applySkin(chosen);
  } catch (error) {
    await warn(`皮肤 ${chosen.name} 用不了：${describe(error)}`);
    if (chosen === FALLBACK_SKIN) throw error;
    await applySkin(FALLBACK_SKIN);
  }
  await bridge.setConfig(skin.name === FALLBACK_SKIN.name ? DEFAULT_SKIN : skin.name);
  await bridge.log(`skin：${skin.name}`);
}

async function applySkin(next: Skin): Promise<void> {
  mountSkin(next);
  skin = next;

  // 内容一变，窗口高度和命中掩码都得跟着变
  resizeObserver?.disconnect();
  resizeObserver = new ResizeObserver(queueRelayout);
  resizeObserver.observe(skinRoot());
  // 窗口自己变了（换到缩放比例不同的显示器）时，元素相对窗口的位置也会变
  resizeObserver.observe(document.documentElement);

  await document.fonts.ready;
  await relayout();
}

/** 让窗口的高度跟上内容，再按现在的布局重算命中掩码 */
async function relayout(): Promise<void> {
  const { width, minHeight, maxHeight } = skin.manifest.window;
  const height = Math.min(maxHeight, Math.max(minHeight, Math.ceil(skinRoot().getBoundingClientRect().height)));
  const widthChanged = width !== size.width;
  if (widthChanged || height !== size.height) {
    await bridge.setPanelSize(width, height);
    size = { width, height };
    // 宽度变了说明换了皮肤。面板这会儿要是正显示着，它的左边不会动，看起来就偏到一边去了
    if (widthChanged) await bridge.centerPanel();
  }
  const mask = await buildHitMask(document.body, width, height, skin.manifest.hitThreshold ?? 0.5);
  await bridge.setHitMask(width, height, encodeRuns(mask));
}

/** 内容或窗口大小变了之后调用。合并到下一帧再算，这期间不管变几次都只算一次 */
function queueRelayout(): void {
  if (relayoutQueued) return;
  relayoutQueued = true;
  requestAnimationFrame(() => {
    relayoutQueued = false;
    void relayout().catch((error: unknown) => console.warn(`重算窗口尺寸和命中掩码失败：${String(error)}`));
  });
}

async function warn(message: string): Promise<void> {
  console.warn(message);
  await bridge.log(message).catch(() => {});
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
