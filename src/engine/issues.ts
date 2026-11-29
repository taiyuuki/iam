/**
 * 把皮肤的问题显示在面板上：窗口底部的一条提示，只给写皮肤的人看。
 *
 * 它不响应鼠标（点击照常落在皮肤上或者穿透），也不参与命中掩码的计算；
 * 而且是浮在窗口上的，不占皮肤的高度。
 */

import type { SkinIssue } from "./inspect";

const MARK = "data-skin-issues";
/** 最多显示这么多条，其余的只说有多少条（全部都在日志里） */
const MAX_LINES = 4;

/** host 是提示条挂在哪里：皮肤容器的父元素（面板里就是 body） */
export function showIssues(host: HTMLElement, skinName: string, issues: SkinIssue[]): void {
  if (issues.length === 0) {
    hideIssues(host);
    return;
  }
  let strip = host.querySelector<HTMLElement>(`[${MARK}]`);
  if (!strip) {
    strip = document.createElement("div");
    strip.setAttribute(MARK, "");
    strip.style.cssText =
      "position:fixed;left:8px;right:8px;bottom:6px;box-sizing:border-box;pointer-events:none;z-index:2147483647;" +
      "padding:6px 10px;border-radius:8px;background:rgb(150 20 30 / 0.92);color:#fff;" +
      "font:12px/1.5 system-ui,-apple-system,'PingFang SC',sans-serif;white-space:pre-wrap;word-break:break-all";
    host.append(strip);
  }
  const lines = issues.slice(0, MAX_LINES).map((issue) => `${issue.level === "error" ? "✖" : "⚠"} ${issue.message}`);
  if (issues.length > MAX_LINES) lines.push(`……还有 ${issues.length - MAX_LINES} 条，都在日志里`);
  strip.textContent = `皮肤「${skinName}」有问题：\n${lines.join("\n")}`;
}

export function hideIssues(host: HTMLElement): void {
  host.querySelector(`[${MARK}]`)?.remove();
}
