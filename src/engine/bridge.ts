/** 和 Rust 侧打交道的全部入口。窗口的显示、隐藏、改尺寸都由 Rust 做，前端只发请求 */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface LauncherConfig {
  /** 当前用的皮肤 */
  skin: string;
}

export const bridge = {
  log: (message: string) => invoke<void>("log", { message }),
  getHotkey: () => invoke<string>("get_hotkey"),
  getConfig: () => invoke<LauncherConfig>("get_config"),
  setConfig: (skin: string) => invoke<void>("set_config", { skin }),

  setPanelSize: (width: number, height: number) => invoke<void>("set_panel_size", { width, height }),
  /** 把面板重新摆到光标所在的显示器上（水平居中）。换了一套宽度不同的皮肤之后用 */
  centerPanel: () => invoke<void>("center_panel"),
  setHitMask: (width: number, height: number, runs: number[]) => invoke<void>("set_hit_mask", { width, height, runs }),
  hide: () => invoke<void>("hide_panel"),

  openUrl: (url: string) => invoke<void>("open_url", { url }),
  copyText: (text: string) => invoke<void>("copy_text", { text }),
  quit: () => invoke<void>("quit"),

  /** 面板被唤出。at 是 Rust 侧按下快捷键的时刻（Unix 时间毫秒），用来量“从按键到画面更新”要多久 */
  onShow: (handler: (at: number) => void) =>
    listen<{ at: number }>("launcher-show", (event) => handler(event.payload.at)),
  onHide: (handler: () => void) => listen("launcher-hide", () => handler()),
};
