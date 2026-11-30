/**
 * 启动器的状态。皮肤模板里通过 `launcher` 访问的就是 createLauncher 返回的那个对象，
 * 所以放在它上面的都是可以给皮肤看的东西；改状态的函数单独返回，只在引擎里用。
 *
 * 以前它是模块级的一个单例，引擎和功能模块都直接 import 它。现在改成可以创建实例：
 * 同一份代码才能在面板之外（预览、测试）配合另一份数据再渲染一遍皮肤。
 */

import { reactive } from "vue";
import { DEFAULT_RESULT_LIMIT, search, type LauncherActions, type LauncherItem } from "./commands";
import type { Platform } from "./platform";

/** 可以给皮肤看的对象：状态，加上几个动作 */
export interface Launcher {
  query: string;
  items: LauncherItem[];
  selectedIndex: number;
  visible: boolean;
  hotkey: string;
  /** 现在是什么系统 */
  platform: Platform;
  /** 当前皮肤的设置项各是多少：清单里的默认值，加上用户改过的。换肤时会换 */
  settings: Record<string, string | number>;

  /** 选中某一项，鼠标划过结果时用 */
  select(index: number): void;
  /** 执行某一项。执行完默认隐藏面板；标了 keepOpen 的（比如切换皮肤）留在原地 */
  run(item: LauncherItem): Promise<void>;
  /** 收起面板 */
  hide(): Promise<void>;
  /** 清空输入 */
  clear(): void;
  /** 把焦点放回搜索框。皮肤里自己放了按钮，点完之后调它，接着打字才打得进去 */
  focus(): void;
}

/** 改状态的函数。给引擎用，不给皮肤 */
export interface LauncherControls {
  setVisible(visible: boolean): void;
  setQuery(query: string): void;
  setSettings(settings: Record<string, string | number>): void;
  moveSelection(step: number): void;
  runSelected(): Promise<void>;
}

export interface LauncherOptions {
  hotkey: string;
  platform: Platform;
  /** 和外界打交道的动作。这样启动器和引擎不会互相 import */
  actions: LauncherActions;
  /** 结果最多列几条。皮肤自己的上限可能不一样，所以每次问一遍 */
  resultLimit?(): number;
  /** 把焦点放回搜索框。搜索框在页面的哪里只有引擎知道 */
  focus?(): void;
}

export function createLauncher(options: LauncherOptions): { launcher: Launcher; controls: LauncherControls } {
  const { actions } = options;

  const launcher: Launcher = reactive({
    query: "",
    items: [] as LauncherItem[],
    selectedIndex: 0,
    visible: false,
    hotkey: options.hotkey,
    platform: options.platform,
    settings: {},

    select(index) {
      if (index >= 0 && index < launcher.items.length) launcher.selectedIndex = index;
    },

    async run(item) {
      if (!launcher.visible) return;
      await item.run();
      setQuery("");
      if (!item.keepOpen) await actions.hide();
    },

    hide: () => actions.hide(),
    clear: () => setQuery(""),
    focus: () => options.focus?.(),
  });

  function setQuery(query: string): void {
    launcher.query = query;
    launcher.items = search(query, actions, options.resultLimit?.() ?? DEFAULT_RESULT_LIMIT);
    launcher.selectedIndex = 0;
  }

  const controls: LauncherControls = {
    setVisible(visible) {
      launcher.visible = visible;
    },
    setQuery,
    setSettings(settings) {
      launcher.settings = settings;
    },
    moveSelection(step) {
      const count = launcher.items.length;
      if (count > 0) launcher.selectedIndex = (launcher.selectedIndex + step + count) % count;
    },
    runSelected() {
      const item = launcher.items[launcher.selectedIndex];
      return item ? launcher.run(item) : Promise.resolve();
    },
  };

  return { launcher, controls };
}
