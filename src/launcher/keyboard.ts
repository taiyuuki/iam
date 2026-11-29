/**
 * 键盘操作挂在引擎上而不是皮肤上：不管皮肤把输入框放在哪，方向键、回车、Esc 的行为都一样。
 */

import { hidePanel, launcher, moveSelection, runSelected } from "./state";

export function installKeyboard(): void {
  window.addEventListener(
    "keydown",
    (event) => {
      // 输入法正在组词时的回车是在选词，不是“执行”
      if (!launcher.visible || event.isComposing) return;
      switch (event.key) {
        case "ArrowDown":
          event.preventDefault();
          moveSelection(1);
          break;
        case "ArrowUp":
          event.preventDefault();
          moveSelection(-1);
          break;
        case "Enter":
          event.preventDefault();
          void runSelected();
          break;
        case "Escape":
          event.preventDefault();
          void hidePanel();
          break;
      }
    },
    true,
  );
}
