// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cut, running, waitSettled } from "./motion";

/** 假装页面上有这些动画。happy-dom 自己没有动画，document.getAnimations 也是假的这个 */
function animations(...list: Array<{ playState: string; startTime: number | null; effect?: { target?: Element | null } }>): void {
  Object.defineProperty(document, "getAnimations", { value: () => list, configurable: true, writable: true });
}

afterEach(() => {
  delete (document as { getAnimations?: unknown }).getAnimations;
});

describe("running（皮肤里正在放的动画）", () => {
  it("只算正在放的：放完的、暂停的、还没建好的都不算", () => {
    animations(
      { playState: "running", startTime: 10 },
      { playState: "finished", startTime: 10 },
      { playState: "paused", startTime: 10 },
      { playState: "idle", startTime: null },
    );
    expect(running()).toBe(1);
  });

  it("给了起点就只算这之后开始的：常驻的装饰动画不算进出出场", () => {
    animations(
      { playState: "running", startTime: 5 },
      { playState: "running", startTime: 100 },
      { playState: "running", startTime: 200 },
    );
    expect(running(50)).toBe(2);
    expect(running(150)).toBe(1);
  });

  it("还没有开始时间的也算：过渡建起来之后要到下一帧才有", () => {
    animations({ playState: "running", startTime: null });
    expect(running(50)).toBe(1);
  });

  it("给了元素就只看它上面的", () => {
    const root = document.createElement("div");
    const other = document.createElement("span");
    animations(
      { playState: "running", startTime: 10, effect: { target: root } },
      { playState: "running", startTime: 10, effect: { target: other } },
      { playState: "running", startTime: 10 },
    );
    expect(running()).toBe(3);
    expect(running(0, root)).toBe(1);
    expect(running(0, other)).toBe(1);
  });

  it("看不到动画的环境（没有 document.getAnimations）里是 0", () => {
    expect(typeof document.getAnimations).toBe("undefined");
    expect(running()).toBe(0);
  });
});

describe("cut（预算用完时动画是不是明显还没放完）", () => {
  /** 一个还会放 remain 毫秒的动画 */
  const almostDone = (remain: number) => ({
    playState: "running",
    startTime: 100,
    currentTime: 900,
    effect: { getComputedTiming: () => ({ endTime: 900 + remain }) },
  });

  it("还剩很多：是被截断了", () => {
    Object.defineProperty(document, "getAnimations", { value: () => [almostDone(90)], configurable: true, writable: true });
    expect(cut(50)).toBe(true);
  });

  it("只剩几十毫秒的不算：过渡要到下一帧才开始放，和预算一样长的动画总会在预算过了几毫秒之后才结束", () => {
    Object.defineProperty(document, "getAnimations", { value: () => [almostDone(12)], configurable: true, writable: true });
    expect(cut(50)).toBe(false);
  });

  it("收起之前就在放的（装饰动画）不算；算不出还剩多久的算", () => {
    const decoration = { playState: "running", startTime: 10, currentTime: 5, effect: { getComputedTiming: () => ({ endTime: 1e9 }) } };
    Object.defineProperty(document, "getAnimations", { value: () => [decoration], configurable: true, writable: true });
    expect(cut(50)).toBe(false);
    Object.defineProperty(document, "getAnimations", { value: () => [{ playState: "running", startTime: 100 }], configurable: true, writable: true });
    expect(cut(50)).toBe(true);
  });

  it("看不到动画的环境里是 false", () => {
    expect(cut(50)).toBe(false);
  });
});

describe("waitSettled（等动画放完）", () => {
  it("没有在放的动画：下一帧就结束", async () => {
    animations({ playState: "finished", startTime: 1 });
    const done = vi.fn();
    void waitSettled(0, 1000).then(done);
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
  });

  it("动画放完了才结束", async () => {
    let list: Array<{ playState: string; startTime: number | null }> = [{ playState: "running", startTime: 100 }];
    Object.defineProperty(document, "getAnimations", {
      value: () => list,
      configurable: true,
      writable: true,
    });
    const done = vi.fn();
    void waitSettled(0, 2000).then(done);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(done).not.toHaveBeenCalled();
    list = [];
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
  });

  it("停不下来的动画：到上限就结束，不会一直等", async () => {
    animations({ playState: "running", startTime: 100 });
    await expect(waitSettled(0, 30)).resolves.toBeUndefined();
  });
});
