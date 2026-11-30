/**
 * 引擎：把皮肤、功能模块、启动器的状态和窗口（通过 bridge）接在一起。
 *
 * 启动时读配置里的皮肤名字，把皮肤渲染出来，量出内容的高度，告诉 Rust 窗口该多大，
 * 再按皮肤的布局算出命中掩码交给 Rust。内容变了就重复后两步。
 *
 * 面板的出入场动画也在这里管。动画是皮肤用 CSS 写的，挂在根元素的 data-visible 上（见 motion.ts）；
 * 引擎管的是什么时候收起窗口，以及什么时候量出来的布局才算数。
 *
 * 引擎可以创建实例，不依赖面板窗口：换一个容器和一个假的 bridge，就能在别处用同样的代码渲染皮肤。
 */

import { nextTick, watch } from "vue";
import type { LauncherActions } from "../launcher/commands";
import { installKeyboard } from "../launcher/keyboard";
import { detectPlatform } from "../launcher/platform";
import { createLauncher, type Launcher } from "../launcher/state";
import type { Bridge, LauncherConfig } from "./bridge";
import { buildHitMask, encodeRuns, preloadHitImages } from "./hitMask";
import { createHitOverlay } from "./hitOverlay";
import { describe as describeElement, inspectSkin, type SkinIssue } from "./inspect";
import { hideIssues, showIssues } from "./issues";
import { cut, flushStyle, running, waitSettled, type LeaveVerdict } from "./motion";
import { focusInput, mountSkin, type SkinView } from "./render";
import { createSkinSource, DEFAULT_SKIN, FALLBACK_SKIN, MAX_TRANSITION_MS, resolveSettings, type Skin } from "./skin";

/** 配置文件和环境变量里都没写快捷键时用它 */
const DEFAULT_HOTKEY = "Alt+Space";

/** 皮肤的设置项写成 CSS 变量时的名字 */
const settingVariable = (key: string) => `--skin-${key}`;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export interface EngineOptions {
  /** 皮肤挂在这个元素里面 */
  container: HTMLElement;
  bridge: Bridge;
}

export interface Engine {
  /** 皮肤能看到的那个对象 */
  readonly launcher: Launcher;
  /** 当前用的皮肤 */
  readonly skin: Skin;
  /** 读配置，装上配置里的那套皮肤 */
  start(): Promise<void>;
  /** 换一套皮肤 */
  useSkin(name: string): Promise<void>;
  /** 重新读一遍当前这套皮肤并挂上。开发皮肤时文件一改就调 */
  reload(): Promise<void>;
  /** 让窗口的高度跟上内容，再按现在的布局重算命中掩码 */
  relayout(): Promise<void>;
  /** 不再用这个引擎：卸掉皮肤，卸掉监听 */
  dispose(): void;
}

export function createEngine(options: EngineOptions): Engine {
  const { container, bridge } = options;
  // 皮肤从哪里来：程序内置的，加上用户目录里的外部皮肤
  const source = createSkinSource(bridge);

  let skin: Skin = FALLBACK_SKIN;
  let view: SkinView | null = null;
  /** 现在占着资源的那套皮肤（外部皮肤的图片是 blob URL）。换掉的时候要释放 */
  let held: Skin | null = null;
  let config: LauncherConfig | null = null;
  /** 上一次告诉 Rust 的窗口尺寸 */
  let size = { width: 0, height: 0 };
  /** 上一套皮肤在容器上写了哪些设置项变量，换肤时要拿走 */
  let settingKeys: string[] = [];
  /** 上一次交给 Rust 的摆放方式 */
  let placement = "";
  let relayoutQueued = false;
  let resizeObserver: ResizeObserver | null = null;
  /** 引擎装上的监听，dispose 的时候逐个卸掉 */
  const stops: Array<() => void> = [];
  let skins: Array<{ name: string; title: string }> = [];
  /** 面板藏着、引擎关动画量布局时没关掉的动画（皮肤写了 !important）。皮肤体检要用 */
  let unfrozen: string[] = [];
  /** 最近一次想用却用不了的皮肤，以及原因。显示在面板上，直到换到一套能用的 */
  let failure: string | null = null;
  /** 正在开发的皮肤（pnpm skin dev）。是它的时候，皮肤的警告也显示在面板上 */
  let devSkin: string | null = null;
  /** 上一次报出去的问题，没变就不重复打日志 */
  let lastIssues = "";
  /** 提示条和命中区叠加挂在皮肤容器的外面（面板里就是 body），不占皮肤的高度 */
  const overlayHost = container.parentElement ?? document.body;
  const overlay = createHitOverlay(overlayHost);

  /**
   * 面板处在哪个阶段。离场（leaving）是“已经开始收起、窗口还在屏幕上”的那一段：
   * 皮肤在放离场动画，不接收操作，预算用完窗口才真的藏起来。
   * 哪个阶段由 Rust 说了算（它管着窗口），这里只是跟着它发来的事件走。
   */
  let phase: "hidden" | "shown" | "leaving" = "hidden";
  /** 入场动画放完了没有。放完之前皮肤可能带着位移、缩放，量出来的布局不算数 */
  let settled = true;
  /** 动画进行中量过布局：等稳定下来要再量一次 */
  let unsettled = false;
  /** 离场动画的时间预算用完之后，让 Rust 收起窗口 */
  let leaveTimer: ReturnType<typeof setTimeout> | null = null;
  /** 这一次离场：从什么时候开始的，动画开始放了没有 */
  let leave: { since: number; ran: boolean; frames: number } | null = null;
  /** 最近一次离场的结论，皮肤体检拿它提醒作者 */
  let leaveVerdict: LeaveVerdict = "unknown";
  /** 量布局是排队做的，见 relayout */
  let measuring: Promise<void> = Promise.resolve();

  const actions: LauncherActions = {
    hotkey: DEFAULT_HOTKEY,
    hide: () => bridge.hide(),
    openUrl: (url) => bridge.openUrl(url),
    copyText: (text) => bridge.copyText(text),
    quit: () => bridge.quit(),
    skins: () => skins,
    useSkin: (name) => useSkin(name),
  };
  const { launcher, controls } = createLauncher({
    hotkey: DEFAULT_HOTKEY,
    platform: detectPlatform(),
    actions,
    resultLimit: () => skin.manifest.resultLimit,
    focus: () => focusInput(container),
  });

  async function start(): Promise<void> {
    stops.push(
      installKeyboard(window, {
        isVisible: () => launcher.visible,
        moveSelection: controls.moveSelection,
        runSelected: controls.runSelected,
        hide: () => launcher.hide(),
      }),
    );

    await bridge.onShow((pressedAt) => {
      // 离场动画放到一半又按了快捷键：不收了
      cancelLeave();
      phase = "shown";
      settled = false;
      controls.setVisible(true);
      focusInput(container);
      const since = performance.now();
      // 量一下从“快捷键按下”到“这一帧画完”过了多久，顺便记下焦点在不在搜索框里
      requestAnimationFrame(() => {
        const focused = document.activeElement?.classList.contains("launcher-input") ? "在" : "不在";
        void bridge.log(`shown：从快捷键按下到这一帧 ${Date.now() - pressedAt} 毫秒，焦点${focused}搜索框里`);
        void settleEnter(since);
      });
    });

    // 只在离场动画有时间预算时才会有：Rust 把收起推迟了，等这里放完动画调 finishHide
    await bridge.onLeave(() => {
      phase = "leaving";
      // 皮肤的根元素去掉 data-visible，离场动画开始放
      controls.setVisible(false);
      leave = { since: performance.now(), ran: false, frames: 0 };
      requestAnimationFrame(watchLeave);
      leaveTimer = setTimeout(finishLeave, skin.manifest.transitions.leave);
    });

    await bridge.onHide(async () => {
      cancelLeave();
      // 没经过离场就收起来了：预算是 0，窗口是直接收的
      const instant = phase === "shown";
      phase = "hidden";
      settled = true;
      const since = performance.now();
      controls.setVisible(false);
      // 趁面板藏着的时候把输入清掉，内容恢复成默认的样子，下次显示时窗口尺寸不用再变
      controls.setQuery("");
      // 让搜索框失焦。它要是带着焦点等到下次显示，窗口一回来就成第一响应者，
      // 系统会在这时冒出一个输入法提示（macOS 上是个“A”），压在皮肤上；唤出之后再重新聚焦就没有这个提示
      (document.activeElement as HTMLElement | null)?.blur?.();
      if (instant) await watchUndeclared(since);
      else void resettle();
    });

    // 开发皮肤时 Rust 盯着皮肤目录，文件一改就通知过来。只管当前这套；改坏了就保持原样，等下次改对了再换
    await bridge.onSkinChanged((changed) => {
      if (changed === skin.name) void reload();
    });

    // Cmd/Ctrl+Shift+H：切换命中区叠加。写皮肤的人用它核对哪里能点、哪里穿透
    const onOverlayKey = (event: KeyboardEvent) => {
      if (!launcher.visible || event.altKey || !(event.metaKey || event.ctrlKey) || !event.shiftKey) return;
      if (event.key.toLowerCase() !== "h") return;
      event.preventDefault();
      void bridge.log(`命中区叠加：${overlay.toggle() ? "开" : "关"}。绿色是点击由面板接收的地方，其余穿透；黄框是搜索框和结果项`);
    };
    window.addEventListener("keydown", onOverlayKey, true);
    stops.push(() => window.removeEventListener("keydown", onOverlayKey, true));

    const [loaded, hotkey, manifests, dev] = await Promise.all([
      bridge.getConfig(),
      bridge.getHotkey(),
      source.listSkins(),
      bridge.skinDev().catch(() => null),
    ]);
    config = loaded;
    devSkin = dev;
    skins = manifests.map(({ name, title }) => ({ name, title }));
    launcher.hotkey = hotkey;
    controls.setQuery("");

    await useSkin(loaded.skin);

    // 面板显示着的时候，皮肤的根元素上带 data-visible，皮肤的出入场动画挂在它上面
    stops.push(watch(() => launcher.visible, (visible) => view?.root.toggleAttribute("data-visible", visible)));
    // 结果和选中项一变就打一行日志，方便从外面（冒烟测试、终端）看到面板里的状态
    stops.push(
      watch(
        () => `${launcher.selectedIndex} | ${launcher.items.map((item) => item.title).join(" | ")}`,
        (summary) => void bridge.log(`list: ${summary}`),
      ),
    );

    await bridge.log(`ready：皮肤 ${skin.name}，快捷键 ${hotkey}`);
  }

  /** 入场动画放完：之后量出来的布局才算数。动画进行中量过的话，现在再量一次 */
  async function settleEnter(since: number): Promise<void> {
    // 看不到动画的时候（比如测试环境里）至少等到清单里的预算；有停不下来的装饰动画时至多等到上限
    await Promise.all([sleep(skin.manifest.transitions.enter), waitSettled(since, MAX_TRANSITION_MS)]);
    if (phase !== "shown" || settled) return;
    settled = true;
    if (unsettled) await relayout();
  }

  /** 离场的头两帧：看皮肤有没有开始放动画。没放的话，面板会原地停到预算用完 */
  function watchLeave(): void {
    if (!leave || phase !== "leaving") return;
    // 过渡要到样式重算时才建起来，先让浏览器算一遍
    flushStyle();
    if (running(leave.since) > 0) leave.ran = true;
    if (!leave.ran && ++leave.frames < 2) requestAnimationFrame(watchLeave);
  }

  /** 离场的预算用完了。记下这一次的结论，让 Rust 收起窗口 */
  function finishLeave(): void {
    leaveTimer = null;
    if (leave) {
      flushStyle();
      leave.ran ||= running(leave.since) > 0;
      leaveVerdict = leave.ran && cut(leave.since) ? "cut" : leave.ran ? "fine" : "silent";
    }
    void bridge.finishHide();
  }

  function cancelLeave(): void {
    if (leaveTimer !== null) clearTimeout(leaveTimer);
    leaveTimer = null;
    leave = null;
  }

  /**
   * 没有离场预算的时候窗口是直接收起的。皮肤要是写了离场动画，它现在正看不见地放一遍：
   * 看一眼，记下来交给体检去说。
   * 只看窗口开始收起之后、在根元素上动起来的：皮肤上常驻的装饰动画不算；
   * 这时搜索框正好失焦，它上面的过渡（比如聚焦时的边框颜色）也不算。
   */
  async function watchUndeclared(since: number): Promise<void> {
    // 皮肤的过渡要到样式重算时才建起来。窗口已经藏了，不会有画面帧来替我们等，
    // 所以自己等 Vue 把 data-visible 去掉，再让浏览器把样式算一遍
    await nextTick();
    if (phase !== "hidden" || !view) return;
    flushStyle();
    const verdict = running(since, view.root) > 0 ? "undeclared" : "fine";
    if (verdict === leaveVerdict) return;
    leaveVerdict = verdict;
    await report();
  }

  /** 窗口藏起来了：动画途中量过布局的话现在再量一次；没有的话也把体检跑一遍，离场的结论靠它说出去 */
  async function resettle(): Promise<void> {
    if (unsettled) await relayout();
    else await report();
  }

  /**
   * 换一套皮肤。想要的那套用不了就退回默认皮肤，默认也不行就退回写在代码里的后备皮肤。
   * “用不了”包括读不到和挂不上（模板有语法错误、根元素不止一个），两种情况走的是同一条退路。
   */
  async function useSkin(name: string): Promise<void> {
    let first = true;
    failure = null;
    for (const candidate of new Set([name, DEFAULT_SKIN, FALLBACK_SKIN.name])) {
      const next = await load(candidate, first);
      first = false;
      if (!next) continue;
      try {
        await applySkin(next);
        break;
      } catch (error) {
        // 这套用不上了，它读进来的资源可以放掉
        source.release(next);
        failure = `皮肤 ${next.name} 用不了：${describe(error)}`;
        await warn(failure);
        // 连写在代码里的后备皮肤都挂不上，就没有别的办法了
        if (next === FALLBACK_SKIN) throw error;
      }
    }
    await bridge.setSkin(skin.name === FALLBACK_SKIN.name ? DEFAULT_SKIN : skin.name);
    await bridge.log(`skin：${skin.name}`);
  }

  /**
   * 重新读一遍当前这套皮肤并挂上。输入和选中的那一项留着。
   * 读不进来、或者挂不上（改到一半的模板常有这种事）就重新挂上原来那一套，等下次改对了再说
   */
  async function reload(): Promise<void> {
    const started = performance.now();
    const selected = launcher.selectedIndex;
    let next: Skin | null = null;
    try {
      next = await source.loadSkin(skin.name);
      failure = null;
      await applySkin(next);
      // applySkin 会把列表重算一遍、选中项归零。这里把原来选中的那一项找回来
      launcher.selectedIndex = Math.max(0, Math.min(selected, launcher.items.length - 1));
    } catch (error) {
      failure = `皮肤 ${skin.name} 重新加载不了：${describe(error)}（保持原样，改好了会再试）`;
      await warn(failure);
      if (next) source.release(next);
      // 清单读不出来的时候原来那套还挂着，什么都不用做；模板挂不上的时候面板已经空了，把原来那套重新挂上
      if (!view) await applySkin(skin).catch(() => {});
      await report();
      return;
    }
    await bridge.log(`reload：皮肤 ${skin.name} 用了 ${Math.round(performance.now() - started)} 毫秒`);
  }

  /** 后备皮肤写在代码里，不用读。别的皮肤从皮肤来源读（内置的或者外部目录里的），读不到就记一笔，返回 null */
  async function load(name: string, first: boolean): Promise<Skin | null> {
    if (name === FALLBACK_SKIN.name) return FALLBACK_SKIN;
    try {
      return await source.loadSkin(name);
    } catch (error) {
      const who = !first && name === DEFAULT_SKIN ? "默认皮肤也" : `皮肤 ${name} `;
      failure = `${who}加载不了：${describe(error)}`;
      await warn(failure);
      return null;
    }
  }

  async function applySkin(next: Skin): Promise<void> {
    view?.unmount();
    // 置空：下面的步骤要是失败了（新皮肤挂不上），调用方要靠它知道面板这会儿是空的
    view = null;

    // 皮肤的设置项：清单里的默认值加上用户改过的，写成 CSS 变量。上一套皮肤的变量先拿走
    for (const key of settingKeys) container.style.removeProperty(settingVariable(key));
    const settings = resolveSettings(next.manifest.settings, config?.skinSettings?.[next.name]);
    settingKeys = Object.keys(settings);
    for (const [key, value] of Object.entries(settings)) container.style.setProperty(settingVariable(key), String(value));
    controls.setSettings(settings);

    view = mountSkin(next, { container, launcher, setQuery: controls.setQuery });
    view.root.toggleAttribute("data-visible", launcher.visible);
    skin = next;
    // 结果最多列几条是皮肤说了算的，换了皮肤就按新的上限把当前的输入重算一遍
    controls.setQuery(launcher.query);

    // 摆放方式和离场动画的时间预算跟着皮肤走，交给 Rust
    const bounds = next.manifest.window;
    await bridge.setPanelPlacement({ placement: bounds.placement, topRatio: bounds.topRatio });
    await bridge.setPanelTransitions(next.manifest.transitions.leave);
    const moved = `${bounds.placement}:${bounds.topRatio}` !== placement;
    placement = `${bounds.placement}:${bounds.topRatio}`;
    const widthChanged = bounds.width !== size.width;

    // 内容一变，窗口高度和命中掩码都得跟着变
    resizeObserver?.disconnect();
    resizeObserver = new ResizeObserver(queueRelayout);
    resizeObserver.observe(view.root);
    // 窗口自己变了（换到缩放比例不同的显示器）时，元素相对窗口的位置也会变
    resizeObserver.observe(document.documentElement);

    await document.fonts?.ready;
    await relayout();

    // 宽度变了的话 relayout 已经重新摆放过；只换了摆放方式、面板又正显示着，就再摆一次
    if (moved && !widthChanged && launcher.visible) await bridge.centerPanel();

    // 新的已经挂上了，上一套占着的资源才可以放掉。挂不上的时候不走这里，那一套还留着顶上
    if (held && held !== next) source.release(held);
    held = next;
  }

  /**
   * 让窗口的高度跟上内容，再按现在的布局重算命中掩码。
   *
   * 一次只量一个（排队）：面板藏着的时候量布局要临时改动皮肤的状态，两个同时量会互相搅。
   */
  function relayout(): Promise<void> {
    const turn = measuring.then(() => measure());
    measuring = turn.catch(() => {});
    return turn;
  }

  /** 现在量出来的布局算不算数：面板藏着（会按完全显示的样子量），或者入场动画已经放完 */
  const stable = (): boolean => phase === "hidden" || (phase === "shown" && settled);

  async function measure(): Promise<void> {
    if (!view) return;
    const nowStable = stable();
    // 入场或离场动画还在放的话，现在量的只是个大概，等稳定下来要再量一次
    unsettled = !nowStable;
    // 面板藏着的时候皮肤停在入场动画的起点上，要按它完全显示的样子量。体检也要在这时候做：它也要量布局
    if (nowStable && phase === "hidden") {
      await measureWhileHidden(view.root, async () => {
        await layout();
        await report();
      });
      return;
    }
    await layout();
    // 动画放到一半去体检，报出来的全是“缩到一半、挪到一半”的假问题
    if (nowStable) await report();
  }

  /**
   * 面板藏着的时候量布局。
   * 这时皮肤停在入场动画的起点上，可能带着位移、缩放，直接量出来的窗口尺寸和点击区域都是错的。
   * 所以先把皮肤摆到完全显示的样子（加上 data-visible），关掉动画，量完再改回去。
   *
   * 改回去要分两步：先在关着动画的状态下让浏览器看一遍“回到了起点”，再把动画放开。
   * 不这样的话，“回到起点”这个变化本身会触发一次离场动画：没人看得见，
   * 但紧接着再唤出时，面板就不是从起点出发的了。
   */
  async function measureWhileHidden<T>(root: HTMLElement, measure: () => Promise<T>): Promise<T> {
    const freeze = document.createElement("style");
    freeze.textContent = "*, *::before, *::after { transition: none !important; animation: none !important; }";
    document.head.append(freeze);
    root.setAttribute("data-visible", "");
    flushStyle();
    // 皮肤在动画上写了 !important 的话这里关不掉，量出来的就还是动画起点那套。记下来，体检去说
    unfrozen = [root, ...root.querySelectorAll<HTMLElement>("[data-hit]")]
      .filter((element) => {
        const style = getComputedStyle(element);
        return (style.transitionProperty && style.transitionProperty !== "none") || (style.animationName && style.animationName !== "none");
      })
      .map(describeElement);
    try {
      return await measure();
    } finally {
      root.removeAttribute("data-visible");
      if (phase === "hidden") flushStyle();
      // 量的中途面板被唤出了：data-visible 是它该有的，放回去
      if (launcher.visible) root.setAttribute("data-visible", "");
      freeze.remove();
    }
  }

  async function layout(): Promise<void> {
    if (!view) return;
    // 轮廓图要先读进来。读完之后量高度、画掩码、体检是紧挨着做的，中间不等：
    // 一等，页面可能刚好重排（比如结果列表刚变长），量出来的就不是同一帧的了
    await preloadHitImages(container);
    const { width, minHeight, maxHeight } = skin.manifest.window;
    const height = Math.min(maxHeight, Math.max(minHeight, Math.ceil(view.root.getBoundingClientRect().height)));
    const masks = buildHitMask(container, width, height, skin.manifest.hitThreshold ?? 0.5);
    const issues = inspectSkin(skin, container, { width, height, regions: masks.regions, brokenImages: masks.brokenImages, leave: leaveVerdict, unfrozen });
    overlay.update(masks.mask, width, height, [...container.querySelectorAll("[data-hit-always]")].map((element) => element.getBoundingClientRect()));

    if (width !== size.width || height !== size.height) {
      await bridge.setPanelSize(width, height);
      // 宽度变了说明换了皮肤。面板这会儿要是正显示着，它的左边不会动，看起来就偏到一边去了
      if (width !== size.width) await bridge.centerPanel();
      size = { width, height };
    }
    await bridge.setHitMask(width, height, encodeRuns(masks.mask));
    await announce(issues);
  }

  /**
   * 体检当前这套皮肤，不在重算布局的时候用（比如面板刚收起来，要看一眼离场动画的结论）。
   * 为了和重算时看到的是同一回事，这里也按现在的布局重新画一遍掩码再量，只是不交给 Rust。
   */
  async function report(): Promise<void> {
    if (!view) {
      hideIssues(overlayHost);
      return;
    }
    await preloadHitImages(container);
    const masks = buildHitMask(container, size.width, size.height, skin.manifest.hitThreshold ?? 0.5);
    await announce(inspectSkin(skin, container, { width: size.width, height: size.height, regions: masks.regions, brokenImages: masks.brokenImages, leave: leaveVerdict, unfrozen }));
  }

  /**
   * 把体检的结果说出去：打日志；有错误、或者正在开发皮肤时，显示在面板上。
   * 警告只在开发皮肤时才显示：平时用的皮肤带点小毛病，不该一直挂着一条红提示。
   */
  async function announce(issues: SkinIssue[]): Promise<void> {
    const summary = issues.map((issue) => `[${issue.level}] ${issue.message}`).join("\n");
    if (summary !== lastIssues) {
      // 上一轮有问题、这一轮没了：也说一声，看日志的人才知道那些问题已经不算数了
      if (lastIssues && !summary) await bridge.log("皮肤问题：都没有了");
      lastIssues = summary;
      for (const issue of issues) await bridge.log(`皮肤问题 [${issue.level}]：${issue.message}`);
    }
    const visible = [...(failure ? [{ level: "error" as const, message: failure }] : []), ...issues].filter(
      (issue) => issue.level === "error" || devSkin !== null,
    );
    if (visible.length > 0) showIssues(overlayHost, skin.name, visible);
    else hideIssues(overlayHost);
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

  function dispose(): void {
    for (const stop of stops) stop();
    stops.length = 0;
    resizeObserver?.disconnect();
    resizeObserver = null;
    cancelLeave();
    if (held) source.release(held);
    held = null;
    overlay.dispose();
    hideIssues(overlayHost);
    view?.unmount();
    view = null;
  }

  return {
    get launcher() {
      return launcher;
    },
    get skin() {
      return skin;
    },
    start,
    useSkin,
    reload,
    relayout,
    dispose,
  };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
