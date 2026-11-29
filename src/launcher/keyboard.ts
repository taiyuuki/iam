/**
 * 键盘操作挂在引擎上而不是皮肤上：不管皮肤把输入框放在哪，方向键、回车、Esc 的行为都一样。
 */

export interface KeyboardTarget {
  isVisible(): boolean;
  moveSelection(step: number): void;
  runSelected(): Promise<void>;
  hide(): Promise<void>;
}

/** 返回一个函数，调了它就不再处理按键 */
export function installKeyboard(target: Window, handler: KeyboardTarget): () => void {
  const listener = (event: KeyboardEvent) => {
    // 输入法正在组词时的回车是在选词，不是“执行”
    if (!handler.isVisible() || event.isComposing) return;
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        handler.moveSelection(1);
        break;
      case "ArrowUp":
        event.preventDefault();
        handler.moveSelection(-1);
        break;
      case "Enter":
        event.preventDefault();
        void handler.runSelected();
        break;
      case "Escape":
        event.preventDefault();
        void handler.hide();
        break;
    }
  };
  target.addEventListener("keydown", listener, true);
  return () => target.removeEventListener("keydown", listener, true);
}
