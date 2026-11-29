/**
 * 启动器的状态。皮肤模板里通过 `launcher` 访问的就是这里导出的那个对象，
 * 所以放在它上面的都是可以给皮肤看的东西；改状态的函数单独导出。
 */

import { reactive } from "vue";
import { search, type LauncherActions, type LauncherItem } from "./commands";

export const launcher = reactive({
  query: "",
  items: [] as LauncherItem[],
  selectedIndex: 0,
  visible: false,
  hotkey: "Alt+Space",

  /** 选中某一项，鼠标划过结果时用 */
  select(index: number) {
    if (index >= 0 && index < launcher.items.length) launcher.selectedIndex = index;
  },

  /** 执行某一项。执行完默认隐藏面板；标了 keepOpen 的（比如切换皮肤）留在原地 */
  async run(item: LauncherItem) {
    if (!launcher.visible) return;
    await item.run();
    setQuery("");
    if (!item.keepOpen) await getActions().hide();
  },
});

let actions: LauncherActions | null = null;

/** 把“和外界打交道的动作”接进来，由引擎启动时调用。这样启动器和引擎不会互相 import */
export function setActions(next: LauncherActions): void {
  actions = next;
  launcher.hotkey = next.hotkey;
}

function getActions(): LauncherActions {
  if (!actions) throw new Error("启动器还没初始化");
  return actions;
}

export function setVisible(visible: boolean): void {
  launcher.visible = visible;
}

export function hidePanel(): Promise<void> {
  return getActions().hide();
}

export function setQuery(query: string): void {
  launcher.query = query;
  launcher.items = search(query, getActions());
  launcher.selectedIndex = 0;
}

export function moveSelection(step: number): void {
  const count = launcher.items.length;
  if (count > 0) launcher.selectedIndex = (launcher.selectedIndex + step + count) % count;
}

export function runSelected(): Promise<void> {
  const item = launcher.items[launcher.selectedIndex];
  return item ? launcher.run(item) : Promise.resolve();
}
