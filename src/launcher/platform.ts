/** 现在是什么系统 */
export type Platform = "macos" | "windows" | "linux";

/**
 * 皮肤可以用它在不同的系统上做细微的调整（字体、快捷键的写法）。
 * 按浏览器报告的平台名和 User-Agent 里的字样判断：Macintosh、Mac Intel 算 macos，Windows、Win32 算 windows，其余都算 linux。
 */
export function detectPlatform(source: { platform: string; userAgent: string } = navigator): Platform {
  const text = `${source.platform} ${source.userAgent}`.toLowerCase();
  if (text.includes("mac")) return "macos";
  if (text.includes("win")) return "windows";
  return "linux";
}
