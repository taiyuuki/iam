/**
 * 把皮肤渲染出来：模板在运行时编译，样式表插到页面里。
 * 模板写错了会在这里抛出异常，由调用方回落到别的皮肤。
 */

import { createApp, type App } from "vue";
import { launcher } from "../launcher/state";
import LauncherInput from "../modules/LauncherInput.vue";
import ResultList from "../modules/ResultList.vue";
import type { Skin } from "./skin";

let app: App | null = null;
const style = document.createElement("style");

/** 皮肤可以用的功能模块。皮肤模板里直接写标签名 */
const modules = { LauncherInput, ResultList };

export function mountSkin(skin: Skin): void {
  unmountSkin();

  style.textContent = skin.css;
  document.head.append(style);
  document.documentElement.style.setProperty("--launcher-width", `${skin.manifest.window.width}px`);

  try {
    app = createApp({
      components: modules,
      // 皮肤模板里通过 launcher 访问状态和动作
      setup: () => ({ launcher }),
      template: skin.template,
    });
    app.config.warnHandler = (message) => console.warn(`皮肤 ${skin.name}：${message}`);
    app.mount("#app");
  } catch (error) {
    app = null;
    throw new Error(`皮肤 ${skin.name} 的模板有问题：${error instanceof Error ? error.message : String(error)}`);
  }

  // 窗口的高度按根元素的自然高度来定，所以根元素必须只有一个
  const root = document.querySelector("#app > *");
  if (!root || root.nextElementSibling) {
    unmountSkin();
    throw new Error(`皮肤 ${skin.name} 的模板必须有且只有一个根元素`);
  }
}

export function unmountSkin(): void {
  app?.unmount();
  app = null;
}

/** 皮肤的根元素。窗口高度跟着它走 */
export function skinRoot(): HTMLElement {
  const root = document.querySelector<HTMLElement>("#app > *");
  if (!root) throw new Error("皮肤还没有渲染出来");
  return root;
}

/** 把光标放进搜索框：面板一唤出来就能直接打字 */
export function focusInput(): void {
  const input = document.querySelector<HTMLInputElement>(".launcher-input");
  if (input && document.activeElement !== input) input.focus();
}
