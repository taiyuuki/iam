/**
 * 皮肤的出入场动画。动画是皮肤用 CSS 写的，挂在根元素的 data-visible 上：
 *
 *   .panel { opacity: 0; transform: translateY(-8px); transition: all var(--launcher-leave) ease-in; }
 *   .panel[data-visible] { opacity: 1; transform: none; transition: all var(--launcher-enter) ease-out; }
 *
 * 引擎不写动画，也不去读 CSS 里写了多长时间：它只看皮肤里还有没有东西在动（见 running），据此决定两件事：
 *   - 入场动画放完之前量出来的布局不算数（皮肤可能带着位移、缩放）
 *   - 离场动画放完了才收起窗口，最多等到皮肤在清单里写的预算
 *
 * 有些浏览器（和测试用的 happy-dom）没有 document.getAnimations，那时什么都看不到，引擎就只按预算来。
 */

/** 看一次离场得出的结论，交给皮肤体检去说 */
export type LeaveVerdict =
  /** 还没收起过 */
  | "unknown"
  /** 预算之内放完了，或者根本没有动画 */
  | "fine"
  /** 预算用完时还在放：面板是在动画中途收起的 */
  | "cut"
  /** 预算大于 0，皮肤却什么都没放：面板原地停了预算那么久才消失 */
  | "silent"
  /** 预算是 0，皮肤却有离场动画：面板直接消失，动画放不出来 */
  | "undeclared";

/** 让浏览器把样式的改动算一遍。过渡是在这一步才建起来的，紧接着看 running 才看得到它 */
export function flushStyle(): void {
  void document.body?.offsetHeight;
}

/**
 * 皮肤里正在放的动画：过渡和关键帧动画都算。
 * 放完的不算，停着不动的也不算（暂停的、放完之后用 forwards 垫着的）。
 * since 给了就只留这之后才开始放的：皮肤上常驻的装饰动画（呼吸灯之类）不算进出入场。
 * target 给了就只看这一个元素上的。
 */
function playing(since?: number, target?: Element): Animation[] {
  if (typeof document.getAnimations !== "function") return [];
  return document.getAnimations().filter((animation) => {
    if (animation.playState !== "running") return false;
    // 只有关键帧效果（过渡也是）才有 target
    if (target && (animation.effect as { target?: Element | null } | null)?.target !== target) return false;
    // 还没正式开始的（startTime 是 null）也留着：过渡建起来之后要到下一帧才有了开始时间
    return since === undefined || typeof animation.startTime !== "number" || animation.startTime >= since;
  });
}

/** 皮肤里正在放的动画有几个 */
export function running(since?: number, target?: Element): number {
  return playing(since, target).length;
}

/** 这个动画还要放多久（毫秒）。算不出来就当作还要很久：宁可多提醒一次 */
function remaining(animation: Animation): number {
  const end = animation.effect?.getComputedTiming().endTime;
  const now = animation.currentTime;
  return typeof end === "number" && typeof now === "number" ? end - now : Infinity;
}

/** 预算用完之后，动画剩下的时间不到这么多就不算被截断 */
const CUT_TOLERANCE_MS = 50;

/**
 * 预算用完的这个时候，离场动画是不是明显还没放完。
 * 只剩几十毫秒的不算：过渡要到样式重算、再到下一帧才开始放，和预算一样长的动画总会在预算过了几毫秒之后才结束，那一点看不出来。
 */
export function cut(since: number): boolean {
  return playing(since).some((animation) => remaining(animation) > CUT_TOLERANCE_MS);
}

/**
 * 等皮肤里这之后开始的动画都放完，最多等 limit 毫秒。
 * 每帧看一次；浏览器不给画面帧的时候（窗口被挡住、藏起来了）到时间也会结束。
 */
export function waitSettled(since: number, limit: number): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (): void => {
      done = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, limit);
    const tick = (): void => {
      if (done) return;
      // 刚改了 data-visible：样式要到重算时才算，过渡也到那时才建起来
      flushStyle();
      if (running(since) === 0) finish();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
