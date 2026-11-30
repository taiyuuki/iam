/**
 * 把皮肤渲染出来：模板在运行时编译，样式表插到页面里。
 * 模板写错了会在这里抛出异常，由调用方回落到别的皮肤。
 */

import { createApp, type App } from "vue";
import { launcherKey } from "../launcher/context";
import type { Launcher } from "../launcher/state";
import LauncherInput from "../modules/LauncherInput.vue";
import ResultList from "../modules/ResultList.vue";
import type { Skin } from "./skin";

/** 皮肤可以用的功能模块。皮肤模板里直接写标签名 */
const modules = { LauncherInput, ResultList };

/** 皮肤挂在什么上面 */
export interface SkinHost {
  /** 皮肤挂在这个元素里面 */
  container: HTMLElement;
  /** 皮肤模板里通过 launcher 访问的那个对象 */
  launcher: Launcher;
  setQuery(query: string): void;
}

export interface SkinView {
  /** 皮肤的根元素。窗口高度跟着它走 */
  root: HTMLElement;
  /** 卸掉皮肤：停掉 Vue、拿走样式表 */
  unmount(): void;
}

export function mountSkin(skin: Skin, host: SkinHost): SkinView {
  const style = document.createElement("style");
  style.textContent = skin.css;
  document.head.append(style);

  // --launcher-width 设两处：皮肤自己（在容器上），还有文档（页面骨架里 body 的宽度读的是它）
  const width = `${skin.manifest.window.width}px`;
  host.container.style.setProperty("--launcher-width", width);
  document.documentElement.style.setProperty("--launcher-width", width);
  // 出入场动画的时间预算也交给皮肤：transition-duration 写 var(--launcher-enter)，时间就只在清单里写一处
  host.container.style.setProperty("--launcher-enter", `${skin.manifest.transitions.enter}ms`);
  host.container.style.setProperty("--launcher-leave", `${skin.manifest.transitions.leave}ms`);

  let app: App | null = null;
  const unmount = (): void => {
    app?.unmount();
    app = null;
    style.remove();
  };

  try {
    app = createApp({
      components: modules,
      // 皮肤模板里通过 launcher 访问状态和动作
      setup: () => ({ launcher: host.launcher }),
      template: skin.template,
    });
    // 功能模块不 import 启动器，从这里拿
    app.provide(launcherKey, { launcher: host.launcher, setQuery: host.setQuery });
    app.config.warnHandler = (message) => console.warn(`皮肤 ${skin.name}：${message}`);
    app.mount(host.container);
  } catch (error) {
    unmount();
    throw new Error(`皮肤 ${skin.name} 的模板有问题：${error instanceof Error ? error.message : String(error)}`);
  }

  // 窗口的高度按根元素的自然高度来定，所以根元素必须只有一个
  const root = host.container.firstElementChild;
  if (!(root instanceof HTMLElement) || root.nextElementSibling) {
    unmount();
    throw new Error(`皮肤 ${skin.name} 的模板必须有且只有一个根元素`);
  }

  return { root, unmount };
}

/** 把光标放进搜索框：面板一唤出来就能直接打字 */
export function focusInput(scope: ParentNode): void {
  const input = scope.querySelector<HTMLInputElement>(".launcher-input");
  if (input && document.activeElement !== input) input.focus();
}
