# iAm 开发计划

iAm 是一个自用的启动器（类似 uTools、Raycast），重点是**皮肤**：皮肤是一个目录，决定面板长什么样、功能模块放在哪、哪里能点哪里穿透。

原理已经验证过，选型不再变：

- 透明窗口做不规则轮廓、半透明、阴影、九宫格拉伸，在 macOS 和 Windows 上逐像素吻合。点击穿透用轮询切换“忽略鼠标事件”，可用。数据和踩过的坑见旁边的 `../tauri-irregular-edge/README.md`。
- 启动器本体（[README](../README.md)）已经是一个能跑的闭环：皮肤引擎、命中掩码、快捷键、输入法切换、换肤、算式和网页搜索。macOS 和 Windows 上的冒烟测试都通过了。

所以计划的主线是两条：

1. 把皮肤从“能换外观的机制”升级成一套稳定的**皮肤 API + 作者工具链**。这是差异化所在，最先做、做扎实。
2. Windows 从一开始就和 macOS 同批：每个里程碑在两个平台上都要过冒烟测试。

## 进度

2026-11-29：M0 接近完成。

- 有了 `pnpm check`（类型检查加单元测试）。写测试时查出并修了命中掩码的一处错误：按矩形算圆角时量错了距离，见 README 的“异形图和点击穿透”。
- **Windows 上的冒烟测试全绿**：Windows 11、150% 缩放，31 项通过（提交 `3cf23d7`）。焦点、失焦收起、再显示时闪不闪都有了实测的结论，见 README。
- 启动时抢不抢键盘焦点：手测过，没问题。
- macOS 上的冒烟测试重跑过了：31 项全过。
- 还差：Windows 上 100% 和 200% 的缩放；用手试一下中文输入法下在面板里打字母会怎样（冒烟测试打字不经过输入法）。

2026-11-29（晚）：M1 做完了四步。前三步已经提交（`4692635`、`cbf5e30`），第四步还没有。

前两步（引擎去掉单例、skin.json 的新字段和皮肤 API）：macOS 和 Windows 上的冒烟测试都重跑通过（macOS 33 项、Windows 31 项，差的两项是输入法）。

第三步（外部皮肤目录和热重载，见 README 的“外部皮肤和皮肤开发”），验证到的：

- `pnpm check` 的 130 个测试、Rust 的 9 个单元测试全过。
- 在这台 Mac 上，皮肤从真实的外部目录加载、显示、截图都正常；清单里写 `placement: center` 的皮肤确实摆在正中。
- 热重载在真机上跑通：从存盘到重新挂载完成大约 200 毫秒（目标是不到 300）；改坏的模板会被拦住，面板保持原样。
- macOS 上的冒烟测试通过（33 项）。**Windows 上还没跑。**

第四步（皮肤体检和命中区叠加，见 README 的“写皮肤时的两个工具”），验证到的：

- `pnpm check` 的 144 个测试、Rust 的 9 个单元测试全过，clippy 没有警告。
- 在真浏览器里：两套内置皮肤没有误报；故意写坏的皮肤（结果项比卡片宽、内容超过 maxHeight、没有 data-hit、标签没闭合）都报对了。
- 命中区叠加用 Cmd+Shift+H 切换，截图确认绿色贴着轮廓、黄框是搜索框和结果项。
- macOS 上的冒烟测试通过（33 项）。**Windows 上还没跑。**

- 引擎去掉了模块级的单例：`createEngine`、`createLauncher`，bridge 变成可以替换的接口。
  用假的 bridge 和 happy-dom 写了引擎的集成测试，不开窗口就能把皮肤挂起来、打字、按键。
- skin.json 的新字段（摆放、结果条数上限、设置项、动画时间预算）和皮肤 API 的新内容（`settings`、`platform`、按类型的插槽、`data-visible`、`launcher.hide` / `clear`）已经能用，见 README。
- 顺带改了三处行为：皮肤挂不上时先退回默认皮肤（以前直接跳到后备皮肤）；没有输入时列出的命令也受 `resultLimit` 限制；面板太高时不会被摆到显示器外面。
- 没解决的问题：**第一次唤出后，面板偶尔停在没画完的画面上。** 大约一百次“启动后第一次唤出”里出现了 7 次，都在有人正在操作这台 Mac 的时候；没人的时候 90 次都没有出现。原因没查清，也没有稳定复现的办法。
  下一步：有人在用的时候复现一次，同时记下焦点变化、光标位置、“忽略鼠标事件”的切换时刻，看是哪一种输入引起的。
- M1 还差：出入场动画（`transitions` 现在只读进来）、形状生成器拆成纯函数、第三套皮肤，以及收尾时 Windows 上的冒烟测试。

## 已定的决策

| | 决定 |
| --- | --- |
| 名字 | 见下表。项目原名 skin-launcher |
| 平台 | macOS 和 Windows 同批；Linux 暂缓 |
| 扩展 | 先只做“脚本命令 + 列表结果”，不做带自己界面的插件 |
| 皮肤编辑器 | 要做，排在 M5，暂缓 |
| 仓库 | 在本仓库上继续；`tauri-irregular-edge` 归档，把它的验证工具移植过来 |
| 皮肤的信任模型 | 皮肤是可信代码（自用、自己写） |

名字的约定：

| 用在哪 | 写法 |
| --- | --- |
| 产品名、窗口标题 | `iAm` |
| 目录 | `iam` |
| 应用标识符 | `com.taiyuuki.iam` |
| Cargo 包、可执行文件 | `iam`（库名 `iam_lib`） |
| 配置目录 | macOS：`~/Library/Application Support/com.taiyuuki.iam/`；Windows：`%APPDATA%\com.taiyuuki.iam\` |
| 环境变量 | `IAM_` 前缀，现在有 `IAM_HOTKEY`、`IAM_KEEP_INPUT_SOURCE` |

## 范围

做：

- 皮肤：外部目录加载、热重载、用户可调的设置项、出入场动画、可选的毛玻璃。
- 启动器：应用启动（带使用频次排序）、算式、网页搜索、系统命令、脚本命令、剪贴板历史、文件搜索。
- 设置界面。

不做（至少现在不做）：

- 带自己界面的插件。皮肤管不到它的内部。
- Linux。
- 皮肤商店、自动更新、签名公证。

## 架构

```
皮肤目录     skin.json · main.html（Vue 模板）· main.css · assets/
   ↕         皮肤 API：<launcher-input> / <result-list>、launcher、CSS 变量
引擎（TS）   跑在面板的 webview 里：皮肤的加载、校验、回退、热重载；查询管线；命中掩码；出入场过渡
   ↕         bridge（invoke / event）
原生（Rust） 窗口 · 穿透轮询 · 全局快捷键 · 输入法 · 应用索引 · 执行动作 · 配置
```

现在已经是这个形状，要动四处：

- `launcher` 变成有版本的皮肤 API，内部状态挪到单独的 store。现在皮肤看到的和引擎内部用的是同一份，以后加功能容易破坏旧皮肤。
- `search()` 从同步函数变成异步的查询管线。
- 皮肤从“打包在前端资源里”变成“内置 + 外部目录”。
- 引擎去掉模块级的单例（`engine/index.ts` 里的 `skin`、`size`，`launcher/state.ts` 里的 `launcher`，`render.ts` 里写死的 `#app`），改成可以创建实例。皮肤编辑器要在别的窗口、用假数据渲染皮肤，靠的就是这个。

## 皮肤

### “高度自定义”指什么

| 级别 | 能做什么 | 现状 | 什么时候做 |
| --- | --- | --- | --- |
| 外观 | 颜色、字体、圆角、间距 | 有 | M1：加用户可调的皮肤设置 |
| 形状 | 异形轮廓、半透明、阴影、点击区域 | 有，已验证 | M3：加毛玻璃；矢量形状以后再说 |
| 布局 | 功能模块放在哪、加装饰元素 | 有 | 不动 |
| 结果项 | 用 `#item` 插槽把一条结果整个换掉 | 有 | M2：按结果类型分插槽 |
| 动效 | 出入场动画、列表过渡 | 没有 | M1 |
| 交互 | 皮肤里放按钮（设置、清空） | 有一部分 | M1：补 `launcher.*` 的动作 |
| 摆放 | 靠上、正中、跟随光标 | 写死在显示器 22% 高的地方 | M1：进 skin.json |

### skin.json

```jsonc
{
  "name": "default",
  "title": "默认皮肤",
  "version": "0.2.0",
  "engine": 1,
  "window": { "width": 552, "minHeight": 322, "maxHeight": 620, "placement": "top", "topRatio": 22 },
  "resultLimit": 9,
  "hitThreshold": 0.5,
  "transitions": { "enter": 120, "leave": 100 },
  "settings": [
    { "key": "accent", "label": "强调色", "type": "color", "default": "#7cb2ff" },
    { "key": "opacity", "label": "不透明度", "type": "range", "min": 0.3, "max": 1, "default": 0.78 }
  ],
  "blur": { "material": "hudWindow" },
  "surfaces": { "main": { "template": "main.html", "style": "main.css" } }
}
```

- 新增的都是可选字段（`window` 里的 `placement`、`topRatio`，以及 `resultLimit`、`transitions`、`settings`、`blur`），旧皮肤不用改。只有破坏性的变更才升 `engine`。
- `settings` 由设置界面渲染成控件，值存进 config。引擎在挂载皮肤之前把它们写成 `--skin-accent` 这样的 CSS 变量。
- `transitions` 是时间预算，引擎设上限（比如 250 毫秒），超时强制收起。
- `blur` 见下面的“毛玻璃”。

### 皮肤 API

- `launcher` 的状态：`query`、`items`、`selectedIndex`、`visible`、`hotkey`，加上 `settings`（皮肤设置项的值）和 `platform`。
- `launcher` 的动作：`select`、`run`（已有），加上 `hide`、`clear`、`openSettings`。
- `LauncherItem` 加三个字段：`type`（`app`、`file`、`calc`、`url`、`search`、`command`、`clip`、`script`）、`iconUrl`（图片图标，应用会用到；现在的 `icon` 只能是文字）、`hint`（右侧的一行提示）。
- `<result-list>`：`#item` 保留为兜底，新增 `#item-app` 这类按类型的插槽；`#empty` 不变。
- 引擎提供的 CSS 变量：`--launcher-width`（已有）、`--skin-*`。面板显示着的时候根元素上带 `data-visible`，给动效用。

### 作者工具链

- **外部皮肤目录**：config 里用 `skinDirs` 配置，默认是配置目录下的 `skins/`，放进 dotfiles 里同步也行。内置皮肤（`default`、`split`）跟着程序打包，其中 `default` 是兜底；外部皮肤不许和内置的重名，免得兜底的那套被覆盖坏。
- **加载**：Rust 命令读目录，把文件内容交给前端。先不引入 asset 协议和新的权限范围，资源大了再换自定义协议。
- **热重载**：`pnpm skin dev <name>`（设环境变量 `IAM_SKIN_DEV` 再启动 `tauri dev`）。Rust 侧用 `notify` 监听皮肤目录，文件变了就重新挂载；同时自动打开 devtools，面板不随失焦收起。
- **校验器**：检查模板的语法、必填的模块、内容有没有超出窗口被裁掉。还要检查 `data-hit-always` 的元素是不是都落在 `data-hit` 的区域里，否则会出现“看不见但会吃掉点击”的地方。出错时在面板上显示“皮肤 X 加载失败：原因，已回退到默认皮肤”，不能只写日志。
- **命中区叠加**：一个快捷键把命中掩码画成红绿覆盖层。
- **形状生成器**：`gen-skin-images.mjs` 算出来的切片值现在要手抄进 CSS，容易抄错，三个“边距”也容易混。改成直接输出一个 CSS 片段，让皮肤 `@import`。生成器的核心是纯函数，拆出来同时给命令行和以后的皮肤编辑器用。

## 窗口与交互

### 出入场动画

收起的流程改成：Rust 发 `launcher-hide` → 皮肤放离场动画 → 前端把皮肤复位到入场的起始状态 → 调原生的 hide。
窗口一直是藏着复用的，复位发生在看不见的时候，所以下次 `show()` 的第一帧就是入场动画的起点，不会先闪一帧完整的面板。

### 点击穿透

轮询的做法对自用够用。两个平台的实测（数据在 `tauri-irregular-edge`）：

| | macOS | Windows |
| --- | --- | --- |
| 光标越界到切换生效 | 0–8 毫秒，偶有 30 毫秒的长尾 | 0–8 毫秒 |
| 越界后被面板吃掉的点击 | 时间窗里有 | 0 次 |
| 切换瞬间两边都没收到的点击 | 102 次里 11–13 次 | 502 次里 22 次，全部是越界后 2 毫秒内按下的 |

Windows 基本不用管。macOS 先做两个便宜的优化：

- 每一轮只取光标的位置。窗口的位置和缩放比例缓存起来，窗口移动或者换显示器时再更新。现在每 4 毫秒要查三次窗口，怀疑长尾来自这里。
- 轮询的间隔试着降到 1–2 毫秒。

彻底消除时间窗要靠平台原生的“按像素判断点击归谁”，限时一天做实验，先确认一个前提：macOS 上点击归谁，很可能是 WindowServer 在事件送到应用之前就按窗口范围和 `ignoresMouseEvents` 定好的。如果是这样，内容视图的 `hitTest:` 返回 nil 只是本窗口把点击吞掉，不会让给下面的窗口。结论不成立就接受现状，在皮肤规范里要求包围盒尽量贴紧轮廓（透明的区域越小，问题越小）。

Windows 上对应的做法是给窗口设区域（`SetWindowRgn`），代价是轮廓外的阴影会被切掉，不采用。

### 毛玻璃

先做 spike，再决定做不做。Tauri 的 `set_effects` 作用在整个窗口上（矩形加圆角），做不了异形。

- macOS：在 WKWebView 底下插一个 `NSVisualEffectView`，用它的 `maskImage` 按形状裁剪，遮罩直接用引擎算好的命中掩码。要验证：和皮肤 PNG 的着色、阴影叠在一起对不对；窗口高度变化时更新遮罩的开销；多显示器。
- Windows：Acrylic 没有按形状遮罩的接口。试试官方的窗口背景（`DWMWA_SYSTEMBACKDROP_TYPE`）能不能用在无边框的透明窗口上。结论很可能是“只支持矩形加圆角”，那就在皮肤规范里写清楚：声明了 `blur` 的皮肤在 Windows 上要么整个窗口矩形模糊，要么不模糊。

### 输入法

- macOS：保持“唤出时切到英文键盘”为默认，环境变量开关改成配置项 `inputMode: "english" | "keep"`。`keep` 模式下要实测中文输入法在面板里组词、候选框的位置（搜中文文件名、用中文做网页搜索时会用到）。
- Windows：没做。M0 先实测中文输入法在 WebView2 的无边框窗口里好不好用，再决定要不要做切换。

### 多显示器

命中掩码按逻辑像素算，Rust 按窗口的缩放比例换算，逻辑上没有问题，但实测的范围很窄：macOS 只测过 1 倍屏，Windows 只测过 150%。用到 Retina 屏、混合缩放、100% 和 200% 的时候要补测。

## 功能与扩展

### 查询管线

```
输入 ──► 同步的 provider（命令、应用索引、算式、链接）──► 立刻出结果
     └─► 异步的 provider（脚本命令、文件搜索）──► 到了再合并进列表
```

- 每次查询带一个 token，过期的结果直接丢掉。
- 异步的防抖 30 毫秒；同步的不防抖，保持现在“打字即出”的手感。
- 打分换成 fzf 那一类（连续匹配、词首有加成），再乘上使用频次，常用的应用排在前面。

### 内置 provider

按做的顺序：

1. **应用**。macOS 扫 `/Applications`、`/System/Applications`、`~/Applications`，读 Info.plist 里的名字和本地化名（搜“终端”能找到 Terminal），图标用 `NSWorkspace` 取出来缓存成 PNG。Windows 扫开始菜单里的 `.lnk`，图标用 `SHGetFileInfo` 取；UWP 应用后做。两个平台都支持在配置里加别名（比如 `wx` 对应微信），目录有变化时增量更新。
2. **系统命令**。锁屏、睡眠、清倒废纸篓、切换外观，两个平台各写一套。
3. **网页搜索、链接、算式**。已经有，搜索引擎改成可配置。
4. **剪贴板历史**。macOS 轮询 `NSPasteboard.changeCount`，Windows 轮询 `GetClipboardSequenceNumber`；去重，只存最近 N 条。
5. **文件搜索**。macOS 用 `mdfind`，不用自己建索引。Windows 没有现成的，可选接 Everything（`es.exe`）；不接的话这项只在 macOS 上有。

### 脚本命令

代替插件系统。`commands/` 目录下每个脚本用注释声明元数据，回车时把输入作为参数运行，按 `mode` 处理输出：

```sh
#!/bin/sh
# @name 翻译
# @keyword tr
# @mode copy      # silent | copy | notify | open | list
echo "$1" | trans -b
```

`list` 模式输出一个 JSON 数组，交给皮肤渲染。这样扩展出来的东西都在皮肤的管理范围内，而且几乎不需要基础设施。带界面的插件等真的需要了，再单独开一种窗口。

### 设置界面

单独的普通窗口，有系统边框，不用皮肤。内容是快捷键录制、皮肤选择（带预览图）、当前皮肤的设置项、各功能的开关、别名。单实例、开机自启、菜单栏和托盘图标一起做。

## 平台差异

| | macOS | Windows |
| --- | --- | --- |
| 异形和穿透 | 已验证，启动器的冒烟测试也过了 | 启动器的冒烟测试也过了（150% 缩放） |
| 收起后把前台还给原来的应用 | `app.hide()` | 不用做：面板一收起，系统自己把前台还给原来的窗口（实测） |
| 输入法 | 切到英文键盘 | 没做。实测唤出、收起时布局不变；用手打字的情况还没试 |
| 应用索引 | Info.plist，`NSWorkspace` 的图标 | 开始菜单的 `.lnk`，`SHGetFileInfo` 的图标 |
| 系统命令 | `osascript`、`pmset` 这些 | `rundll32` 这些 |
| 剪贴板有没有变 | `NSPasteboard.changeCount` | `GetClipboardSequenceNumber` |
| 文件搜索 | `mdfind` | 没有现成的 |
| 毛玻璃 | `NSVisualEffectView` 加 `maskImage` | 实验性 |
| 冒烟测试 | `scripts/macos-smoke.sh` | `scripts/windows-smoke.cmd`（PowerShell 里启动）：31 项通过，只跑过 150% 缩放 |

Linux 暂缓，但平台相关的代码现在就是分开写的（`panel.rs`、`input_source.rs`、`click_through.rs` 里都按系统条件编译），以后要加不用重构。

## 目录结构

M1–M4 逐步长成这样：

```
src/
  engine/      皮肤引擎：加载、校验、回退、热重载；命中掩码；出入场过渡；皮肤设置项
  launcher/    store（内部状态）、pipeline（查询管线）、ranking（打分）、keyboard
  providers/   apps、calculator、web、system、scripts、clipboard、files
  modules/     LauncherInput.vue、ResultList.vue
  settings/    设置窗口的前端，是第二个页面入口
  shape/       形状生成器的核心（纯函数），命令行和皮肤编辑器共用
src-tauri/src/
  panel.rs、click_through.rs、input_source.rs、config.rs   已经有
  skins.rs     列出、读取、监听皮肤目录
  index/       应用索引：apps、icons，按平台分文件
  actions.rs   启动应用、运行脚本、系统命令
public/skins/  内置皮肤，位置不动
docs/          皮肤规范、皮肤 API、各平台的注意事项
scripts/       形状生成器的命令行、两个平台的冒烟测试和它们用的工具、皮肤脚手架
```

## 里程碑

| | 内容 | 做完的标准 |
| --- | --- | --- |
| M0 基线 | Windows：移植冒烟测试，把现有功能跑通。纯函数补 vitest。`pnpm check` 一条命令跑完类型检查和单测 | 两个平台各有一条冒烟测试命令，都是全绿。Windows 上的未知项都有实测的结论：焦点、失焦收起、输入法、再显示时闪不闪、100% 和 200% 的缩放 |
| M1 皮肤 API 与工具链 | “皮肤”一节的全部，加出入场过渡；引擎去掉单例 | 第三套皮肤只用新能力写成，引擎没有为它改代码。`pnpm skin dev` 从改文件到重新挂载不到 300 毫秒。旧的两套皮肤不改也能用。引擎不再依赖面板窗口：换成假数据的 bridge 之后，能在别的窗口里渲染同一套皮肤。两个平台的冒烟测试通过 |
| M2 启动器本体 | 查询管线、应用索引和图标、频次排序、系统命令、设置界面、单实例和自启 | 在两个平台上各当一周主力启动器。冒烟测试加上应用搜索、启动、排序 |
| M3 视觉 | 毛玻璃的 spike 和实现；macOS 穿透的优化和 `hitTest:` 实验 | 毛玻璃皮肤的像素检查通过。每个实验都有书面结论：做还是不做，为什么 |
| M4 扩展 | 脚本命令、剪贴板历史、文件搜索、按类型的插槽 | 写出 3 个自己真在用的脚本命令。新功能都进了冒烟测试 |
| M5 皮肤编辑器 | 见下一节。暂缓，M1–M4 之后再排 | 用它调出一套新皮肤并导出，结构化的部分全程不用手改文件 |

M1 排在 M2 前面：皮肤 API 得先定下来，否则应用图标、结果类型这些字段加进去时，皮肤要跟着返工。

M0 里 Windows 的冒烟测试是这么移植的：`macos-tool.swift` 的子命令用 C# 再写了一遍（`scripts/windows-tool.cs`），截屏、模拟鼠标、启动和结束进程的部分搬的是 `tauri-irregular-edge/scripts/probe.cs` 里已经验证过的代码。两个平台先各有一个脚本（`macos-smoke.sh`、`windows-smoke.sh`），都跑绿之后再合并成一个。在 Mac 上改了 Windows 的工具，用 `scripts/win-check/check.sh` 检查能不能编译。

## 皮肤编辑器（M5，暂缓）

到的时候再细化，现在先定形态和要留的口子。

形态：不是从空白开始拖控件，而是围着一套已有的皮肤调：

- 左边是编辑：skin.json 的结构化部分（窗口、摆放、设置项、动效时长）用表单；形状用滑块调参数，实时出图；模板和 CSS 用代码编辑器。
- 右边是实时预览，可以切换场景：没有输入、几条不同类型的结果、很长的标题、深色和浅色的背景。
- 预览里能点选元素，切换它是不是命中区（写回模板里的 `data-hit`）。

现在（M1）就要留的口子：

1. 引擎可以创建实例，能用假数据在任意窗口里渲染皮肤。编辑器的预览靠这个。
2. 形状生成器的核心是纯函数，命令行和编辑器共用。
3. 校验器、命中区叠加、热重载做成独立的模块，编辑器直接复用。
4. skin.json 的结构化字段是这些信息的唯一来源，编辑器只读写它们；模板和 CSS 当作自由代码。

预览只需要浏览器，所以编辑器可以先做成一个纯网页，之后再嵌进 iAm 的一个窗口里读写文件。

## 风险

| 风险 | 对策 |
| --- | --- |
| Windows 上还没测的部分 | 100% 和 200% 的缩放；中文输入法下的实际输入。都只要用手试一下 |
| macOS 穿透的时间窗 | 见“点击穿透”。实验不成立就接受现状 |
| 皮肤就是代码：模板里写 `<script>` 是会执行的 | 自用按信任处理。按现在的写法，应用自己的命令不受 capabilities 约束，皮肤能调到的只有 `open_url`、`copy_text`、`set_config`、`quit`。以后要分享皮肤，再用 `tauri_build` 的 `app_manifest` 给命令加权限，模板里禁掉 `<script>` |
| 毛玻璃做不成 | spike 限时。做不成就停在半透明 PNG，现在的效果已经验证过 |
| Retina 和混合缩放没测过 | 第一次用在这类屏幕上之前，先跑一遍冒烟测试 |
| 结果变多以后超出 `maxHeight` | `resultLimit`；选中的那项自动滚进可视区；滚动条隐藏 |
