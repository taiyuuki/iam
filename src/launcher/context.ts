/**
 * 功能模块（<launcher-input>、<result-list>）不 import 某一个具体的启动器：用哪一个，由挂载皮肤的引擎通过 provide 告诉它们。
 * 这样同一份模块既能在面板里用，也能在别的窗口里（预览、测试）配合另一个启动器实例用。
 */

import { inject, type InjectionKey } from "vue";
import type { Launcher } from "./state";

export interface LauncherContext {
  launcher: Launcher;
  setQuery(query: string): void;
}

export const launcherKey: InjectionKey<LauncherContext> = Symbol("launcher");

/** 功能模块在 setup 里调它拿到启动器。模块只会出现在皮肤模板里（是引擎注册的），拿不到就是用错了地方 */
export function useLauncher(): LauncherContext {
  const context = inject(launcherKey, null);
  if (!context) throw new Error("功能模块只能写在皮肤模板里");
  return context;
}
