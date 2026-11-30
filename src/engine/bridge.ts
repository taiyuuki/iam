/**
 * 和 Rust 侧打交道的全部入口。窗口的显示、隐藏、改尺寸都由 Rust 做，前端只发请求。
 *
 * 写成接口是为了能换：测试和预览用一个假的 bridge，就能不开窗口把皮肤渲染出来。
 */

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export interface LauncherConfig {
  /** 当前用的皮肤 */
  skin: string;
  /** 每套皮肤的设置项各是多少：皮肤名 -> (设置项 -> 值) */
  skinSettings?: Record<string, Record<string, string | number>>;
}

/** 面板摆在显示器的什么位置，和 skin.json 里的 window.placement、window.topRatio 对应 */
export interface PanelPlacement {
  placement: "top" | "center" | "cursor";
  topRatio: number;
}

/** 外部皮肤目录里的一套皮肤，目录名就是皮肤名 */
export interface ExternalSkinInfo {
  name: string;
  dir: string;
}

/** 读进来的一套外部皮肤。path 是相对皮肤目录的路径，data 是文件内容的 base64 */
export interface SkinFiles {
  name: string;
  dir: string;
  files: Array<{ path: string; data: string }>;
}

export interface Bridge {
  log(message: string): Promise<void>;
  getHotkey(): Promise<string>;
  getConfig(): Promise<LauncherConfig>;
  setSkin(name: string): Promise<void>;

  /** 外部皮肤：放在程序之外的目录里，由 Rust 读进来（见 src-tauri/src/skins.rs） */
  listExternalSkins(): Promise<ExternalSkinInfo[]>;
  readExternalSkinManifest(name: string): Promise<string>;
  readExternalSkin(name: string): Promise<SkinFiles>;

  /** 皮肤加载之后告诉 Rust 这套皮肤想怎么摆。之后每次唤出面板都按它来 */
  setPanelPlacement(placement: PanelPlacement): Promise<void>;
  setPanelSize(width: number, height: number): Promise<void>;
  /** 把面板重新摆一次（还是光标所在的显示器）。换了一套宽度不同的皮肤之后用 */
  centerPanel(): Promise<void>;
  /** 皮肤加载之后把离场动画的时间预算交给 Rust。之后每次收起，Rust 都先给前端留出这段时间（见 onLeave） */
  setPanelTransitions(leave: number): Promise<void>;
  setHitMask(width: number, height: number, runs: number[]): Promise<void>;
  /** 收起面板。皮肤的离场动画有时间预算时，要等动画放完窗口才真的收起（见 onLeave） */
  hide(): Promise<void>;
  /** 离场动画放完了（或者预算用完了），现在就收起窗口 */
  finishHide(): Promise<void>;

  openUrl(url: string): Promise<void>;
  copyText(text: string): Promise<void>;
  quit(): Promise<void>;

  /** 面板被唤出。at 是 Rust 侧按下快捷键的时刻（Unix 时间毫秒），用来量“从按键到画面更新”要多久 */
  onShow(handler: (at: number) => void): Promise<UnlistenFn>;
  /** 面板开始收起，窗口还在屏幕上：皮肤该放离场动画了。只在离场动画有时间预算时才会有，之后一定跟着一次 onHide */
  onLeave(handler: () => void): Promise<UnlistenFn>;
  /** 面板收起来了，窗口已经不在屏幕上 */
  onHide(handler: () => void): Promise<UnlistenFn>;
  /** 正在开发的皮肤（pnpm skin dev）。没在开发就是 null */
  skinDev(): Promise<string | null>;
  /** 开发皮肤时（pnpm skin dev），这套皮肤的文件被改了。参数是皮肤名 */
  onSkinChanged(handler: (name: string) => void): Promise<UnlistenFn>;
}

/** 真的那一个：走 Tauri 的 invoke 和事件 */
export function createTauriBridge(): Bridge {
  return {
    log: (message) => invoke<void>("log", { message }),
    getHotkey: () => invoke<string>("get_hotkey"),
    getConfig: () => invoke<LauncherConfig>("get_config"),
    setSkin: (name) => invoke<void>("set_skin", { name }),
    skinDev: () => invoke<string | null>("skin_dev"),

    listExternalSkins: () => invoke<ExternalSkinInfo[]>("list_external_skins"),
    readExternalSkinManifest: (name) => invoke<string>("read_external_skin_manifest", { name }),
    readExternalSkin: (name) => invoke<SkinFiles>("read_external_skin", { name }),

    setPanelPlacement: ({ placement, topRatio }) => invoke<void>("set_panel_placement", { placement, topRatio }),
    setPanelTransitions: (leave) => invoke<void>("set_panel_transitions", { leave }),
    setPanelSize: (width, height) => invoke<void>("set_panel_size", { width, height }),
    centerPanel: () => invoke<void>("center_panel"),
    setHitMask: (width, height, runs) => invoke<void>("set_hit_mask", { width, height, runs }),
    hide: () => invoke<void>("hide_panel"),
    finishHide: () => invoke<void>("finish_hide"),

    openUrl: (url) => invoke<void>("open_url", { url }),
    copyText: (text) => invoke<void>("copy_text", { text }),
    quit: () => invoke<void>("quit"),

    onShow: (handler) => listen<{ at: number }>("launcher-show", (event) => handler(event.payload.at)),
    onLeave: (handler) => listen("launcher-leave", () => handler()),
    onHide: (handler) => listen("launcher-hide", () => handler()),
    onSkinChanged: (handler) => listen<string>("skin-changed", (event) => handler(event.payload)),
  };
}
