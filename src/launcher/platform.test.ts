import { describe, expect, it } from "vitest";
import { detectPlatform } from "./platform";

describe("detectPlatform", () => {
  it.each([
    ["macOS", { platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15" }, "macos"],
    ["Windows", { platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" }, "windows"],
    ["Linux", { platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36" }, "linux"],
    // 平台名不可靠的时候看 User-Agent
    ["只有 User-Agent 里的 Macintosh", { platform: "", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" }, "macos"],
    ["Apple Silicon 的 Mac", { platform: "Macintosh", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" }, "macos"],
  ])("%s", (_label, source, expected) => {
    expect(detectPlatform(source)).toBe(expected);
  });
});
