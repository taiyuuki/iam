# iAm

一个自用的跨平台启动器，重点是**皮肤**：皮肤是一个目录，决定面板长什么样、功能模块放在哪、哪里能点哪里穿透。
方案验证（Tauri 透明窗口能不能做不规则轮廓、点击穿透怎么做）在旁边的 `../tauri-irregular-edge` 里，这里是从零开始的正式项目。
接下来的开发计划见 [docs/plan.md](docs/plan.md)。

现在能用的：Alt+Space 唤出面板（可以在配置里改），打字即筛选，方向键选择，回车执行，Esc 或点到别处收起。
能搜到的内容有：切换皮肤、算式（`12*34`）、网址、网页搜索（`g 关键词`、`b`、`gh`、`w`）。
应用索引、插件、设置界面、皮肤编辑器都还没有。

两个平台上的冒烟测试都是全绿的。macOS 上最近一次是在 M1 全部做完之后跑的（33 项）；
Windows 上最近一次是在皮肤体检那一步之后（31 项），M1 最后三步（出入场动画、形状生成器、第三套皮肤）还没有在 Windows 上跑过。Linux 暂缓。

## 跑起来

```sh
pnpm install
pnpm tauri dev                              # 开发模式
pnpm exec tauri build --debug --no-bundle   # 编一个不带安装包的版本
pnpm check                                  # 类型检查 + 单元测试
scripts/macos-smoke.sh                      # macOS 上的冒烟测试（要先编出上面那个版本）
scripts\windows-smoke.cmd                   # Windows 上的冒烟测试，PowerShell 或 cmd 里跑（同样要先编）
node scripts/gen-skin-images.mjs            # 皮肤改了 shapes.json 之后，重新生成异形图和 shapes.css（见“异形图和点击穿透”）
```

构建命令里的 `exec` 不能省：`package.json` 里有个叫 `tauri` 的脚本（内容是 `tauri dev`），
写成 `pnpm tauri build` 会先匹配到它，结果是跑进了开发模式，而且不报错。

`pnpm tauri dev` 和构建写的是同一个文件（`src-tauri/target/debug/iam`），但开发模式的二进制不嵌前端，
要从 Vite 开发服务器加载。所以跑过 `pnpm tauri dev` 之后要跑冒烟测试，得先重新构建。
拿到的是开发模式的二进制时，冒烟脚本会直接停下来说明这一点。

Windows 的冒烟测试在 PowerShell 或 cmd 里用 `scripts\windows-smoke.cmd` 启动。它做的事是找到 Git for Windows 自带的 bash，
用它去执行 `scripts/windows-smoke.sh`（脚本依赖 bash 和它带来的工具，PowerShell 跑不了）；在 Git Bash 里可以直接跑后者。
测试用的两个工具（`scripts/windows-tool.cs`、`scripts/windows-backdrop.cs`）用系统自带的 .NET Framework 编译，不用另装 SDK。
不开 Windows 也能先检查它们能不能编译：`scripts/win-check/check.sh`。它需要 .NET SDK，按 C# 5 和 .NET Framework 4.8 编，
和 Windows 上系统自带的 `csc` 是同一套限制，所以这里能过，那边基本也能过。

### 快捷键和配置

配置文件在 macOS 上是
`~/Library/Application Support/com.taiyuuki.iam/config.json`（应用启动时也会把这个路径打出来）：

```json
{
  "skin": "default",
  "hotkey": "Alt+Space"
}
```

`skin` 是当前用的皮肤，`hotkey` 是唤出面板的全局快捷键（不写就是 `Alt+Space`，写法和 Tauri 的一样，例如 `Cmd+Shift+Space`、`Ctrl+Alt+K`）。
**一个快捷键只能被一个程序注册。** 如果别的程序（比如终端）已经占了它，这里注册会失败或者按了没反应，
应用启动时会把失败原因打出来。

还有两项也写在这个文件里：

- `skinSettings`：每套皮肤的设置项各是多少，按皮肤名分组，比如 `{"split": {"opacity": 0.5}}`。值不对的那一项退回默认值。
- `skinDirs`：额外的皮肤目录，支持 `~`。不写就只有配置目录下的 `skins/`。见下面“外部皮肤和皮肤开发”。

### 输入法（只在 macOS 上）

面板里要打的是命令、网址、算式。所以面板显示时会切到英文键盘，收起时切回原来的输入法。
想让它别动输入法，设环境变量 `IAM_KEEP_INPUT_SOURCE=1`。Windows 上还没有做这件事；
Windows 上的冒烟测试会把面板唤出、收起前后的输入法打印出来，只记录、不判定。

## 皮肤怎么写

一个皮肤是一个目录，现在都放在 `public/skins/` 下，`public/skins/index.json` 列出所有皮肤的名字：

```
skins/default/
  skin.json     清单
  main.html     主面板的模板（一个 Vue 模板，运行时编译，不用单独构建）
  main.css      主面板的样式
  shapes.json   轮廓图的描述。可以没有。有了的话，scripts/gen-skin-images.mjs 按它生成 assets/ 里的图和 shapes.css
  shapes.css    生成的，不要手改：九宫格那两行，加上边距、本体大小这些变量。main.css 里 @import "shapes.css"
  assets/       图片等资源，模板和样式里用相对路径引用
```

`skin.json`：

```json
{
  "name": "default",
  "title": "默认皮肤",
  "version": "0.1.0",
  "engine": 1,
  "window": { "width": 552, "minHeight": 322, "maxHeight": 620 },
  "hitThreshold": 0.5,
  "surfaces": { "main": { "template": "main.html", "style": "main.css" } }
}
```

- `engine` 是皮肤面向的引擎版本，和程序里的不一致时这套皮肤会被拒绝。
- `window.width` 是面板宽度；高度由内容决定，夹在 `minHeight` 和 `maxHeight` 之间。
- `hitThreshold` 见下面“哪里能点”。

下面这些不写就用默认值：

- `window.placement`：面板摆在显示器的什么位置，`top`（上部，默认）、`center`（正中）、`cursor`（光标右下方）。
  `window.topRatio`：`top` 的时候上边缘放在显示器高度的百分之几处，默认 22。
- `resultLimit`：结果最多列几条，默认 8。没有输入时列出的命令也受它限制，皮肤要保证放得下。
- `settings`：暴露给用户的设置项，每项是 `{ key, label, type, default }`，`type` 是 `color` 或 `range`（`range` 还有 `min`、`max`、`step`）。
  每一项的值写成 CSS 变量 `--skin-<key>`，皮肤里写 `var(--skin-accent, #7cb2ff)`；也放在 `launcher.settings` 上。
  用户改过的值存在配置文件的 `skinSettings` 里（按皮肤名分组），现在只能手改配置文件。值不对的那一项退回默认值。
- `transitions`：`{ enter, leave }`，入场、离场动画的时间预算（毫秒），默认都是 0（不做动画），最多 250。动画怎么写见下面“出入场动画”。

### 模板里能写什么

模板是一个 Vue 模板，根元素必须只有一个，高度跟着内容走（窗口高度就是这么量出来的）。
里面必须放两个功能模块：

| 模块 | 作用 | 皮肤能改什么 |
| --- | --- | --- |
| `<launcher-input placeholder="…">` | 搜索框 | 位置、样式（`.launcher-input`）、占位文字 |
| `<result-list>` | 结果列表 | 位置、样式；用插槽把“一条结果长什么样”换掉（见下）；用 `#empty` 换掉没有结果时的提示 |

插槽的写法：`#item-calc` 这样按类型的插槽只管那一种结果，`#item` 管其余的，都不写就用引擎自带的。
插槽里能拿到 `item`（`type`、`title`、`subtitle`、`icon`）、`index`、`selected`。现在的类型有 `command`、`calc`、`url`、`search`。

模板里可以通过 `launcher` 读到状态：`query`、`items`、`selectedIndex`、`visible`、`hotkey`、`settings`（当前皮肤的设置项各是多少），
以及 `platform`（`macos`、`windows`、`linux`）。也可以调它的动作：`launcher.select(序号)`、`launcher.run(条目)`、`launcher.hide()`、`launcher.clear()`、
`launcher.focus()`（皮肤里自己放了按钮，点完把焦点放回搜索框，不然接着打字打不进去）。
面板显示着的时候，皮肤根元素上带 `data-visible`，出入场动画挂在它上面。
键盘操作（方向键、回车、Esc）挂在引擎上，和皮肤无关。

参考三套内置皮肤：`skins/default`（深色、一整块异形图、用引擎自带的结果项）、`skins/split`（浅色、搜索条和结果卡片是两个分开的形状、
结果项用自己的结构）、`skins/slim`（跟着光标出现的窄条：出入场动画、设置项、按类型的插槽、皮肤自己的按钮，用的都是后来加的能力）。
写 `slim` 的时候只给皮肤 API 补了一个 `launcher.focus()`，别的没有为它改过代码。

### 出入场动画

动画是皮肤用 CSS 写的，挂在皮肤根元素的 `data-visible` 上：面板唤出时引擎给它加上，开始收起时去掉。

```css
.slim {
  opacity: 0;
  transform: translate(-8px, -8px) scale(0.96);
  transition: all var(--launcher-leave) ease-in; /* 离场：去掉 data-visible 之后放的就是这一段 */
}
.slim[data-visible] {
  opacity: 1;
  transform: none;
  transition: all var(--launcher-enter) ease-out; /* 入场 */
}
```

清单里的 `transitions` 是时间预算，引擎同时把它们写成 CSS 变量 `--launcher-enter`、`--launcher-leave`，所以时间只要在清单里写一处：

- `leave` 是离场动画最多能放多久。要收起面板时，Rust 先通知前端，等这么久（或者动画更早就放完了）才真的把窗口藏起来；前端卡住了，Rust 会强制收起。
- `enter` 是入场动画至少要等多久。引擎要等动画放完（看不到动画的环境里就等满这段时间）才认为布局定了，这之间量出来的不算数。

写的时候要知道的：

- 离场动画要写在**没有** `data-visible` 的那一侧（过渡是按“变化之后的样式”里声明的）。
- 动画可以改透明度、位移、缩放。面板藏着的时候引擎会先把皮肤摆到完全显示的样子、关掉动画再量布局，所以窗口尺寸和点击区域不会跟着动画走偏。
  前提是动画挂在 `data-visible` 上：用 `launcher.visible` 去绑 `:class` 的话，引擎不知道该把皮肤摆成什么样。
- 面板是藏着复用的。收起之后皮肤停在入场动画的起点上，下一次唤出的第一帧就是起点，不会先闪一帧完整的面板。
- 离场动画期间面板不接收操作，点击一律穿透；这时再按快捷键是“不收了，重新唤出”。
- `leave` 是 0 就没有离场：窗口直接收起，和以前一样。
- **离场动画期间键盘焦点还在面板上**（按 Esc 收起的话）：紧接着打的字会丢。不想要就把 `leave` 设成 0，或者把离场写短一点。
- 预算和动画对不上时体检会说：动画比 `leave` 长（没收完就收起了）、有预算但没有离场动画（面板原地停到预算用完）、皮肤写了离场动画但 `leave` 是 0（动画放不出来）。

### 异形图和点击穿透

- 用带透明通道的 PNG 当背景，九宫格拉伸（CSS `border-image`）。这样的图不用手画，也不用自己算切片值：
  在皮肤目录里写一个 `shapes.json` 描述形状（圆角矩形，可以带一条尾巴、一个缺口，阴影烘在图里；字段见 `src/shape/shape.ts`），
  运行 `node scripts/gen-skin-images.mjs`。它按描述生成图片，再生成一个 `shapes.css`：九宫格那两行（写到描述里 `selector` 指的那个选择器上），
  加上一组变量——`--<名字>-margin-*`（图片四周的透明边距）、`--<名字>-body-width` / `body-height`（本体的大小）、`--<名字>-tail`（尾巴伸出去多长）、
  `--<名字>-slice-*`（九宫格四条边的宽度）。`main.css` 开头写 `@import "shapes.css"`，给内容留白时用这些变量，不要手抄数字。
  外部皮肤一样可以用：`node scripts/gen-skin-images.mjs <皮肤目录>`。
- `main.css` 里的 `@import "x.css"` 在读进来的时候会展开成那个文件的内容（内置的、外部皮肤都一样），所以样式可以分成几个文件。
- **点击区域要自己声明**：给画着轮廓的元素加 `data-hit`。
  - 元素设了 `border-image`：按图片的 alpha 逐像素判断，alpha ≥ `hitThreshold` 的地方才算面板（阴影是半透明的，会被穿透）。
  - 没设：按元素自己的矩形算（圆角也算进去）。圆角比边还长时（比如 `border-radius: 999px` 的胶囊形）按 CSS 的规则缩小。
- `<launcher-input>` 和每一条结果自带 `data-hit-always`，永远是实体。
- 皮肤图四周要留透明边距给阴影，所以**内容区要让开边距和本体之外的部分**（比如尾巴）。
  内容叠不到图的可见部分上时，参见 `skins/split/main.css` 里 `.bar-content` 的做法：用负外边距抵消边框，
  不要用绝对定位（它是从边框里面开始算的）。

皮肤加载不了或者模板有错时，会退回默认皮肤；默认皮肤也不行时，退回写在代码里的后备皮肤（`src/engine/skin.ts`）。

### 写皮肤时的两个工具

**皮肤体检。** 每套皮肤挂上之后引擎会检查一遍，问题打在日志里（搜“皮肤问题”）：

- 标签配不配对。打包后的 Vue 遇到闭合错了的标签会直接报错，皮肤挂不上；开发模式下的 Vue 是容忍的，这时由体检报出来。
- 轮廓图加载不了。对应的区域退回到按矩形算点击。
- 搜索框和结果项有没有伸出轮廓。伸出去的部分看不见，但点击会被面板吃掉。
- 它们有没有超出窗口。多半是 `maxHeight` 太小：内容被裁掉了，但按方向键还会选中看不见的那几条。
- 九宫格的四条边框加起来是不是比元素还大，是的话中间的部分会被压没。
- 皮肤里一个 `data-hit` 元素都没有。
- 出入场动画和预算对不对得上：离场动画没放完面板就收起了；有预算但皮肤没有离场动画；皮肤写了离场动画但 `leave` 是 0。
- 皮肤在 `transition` / `animation` 上写了 `!important`：面板藏着的时候引擎关不掉它的动画，量出来的布局可能不对。

问题都改好了的时候，日志里会有一行“皮肤问题：都没有了”。
有错误时（皮肤用不了、已经回退），原因显示在面板底部，直到换到一套能用的。
警告只在用 `pnpm skin dev` 开发皮肤时显示在面板上，平时只记日志：平时用的皮肤带点小毛病，不该一直挂着一条红提示。

**命中区叠加。** 面板显示着的时候按 Cmd+Shift+H（Windows 是 Ctrl+Shift+H）：绿色是点击由面板接收的地方，其余穿透；
黄框是搜索框和结果项。再按一次关掉。写完点击区域的声明后，用它核对一遍最省事。

## 外部皮肤和皮肤开发

皮肤不用打包进程序。放在皮肤目录里的，程序启动时会自己找出来，和内置的一起列在“切换皮肤”里。

- **皮肤目录**：配置目录下的 `skins/`（macOS 是 `~/Library/Application Support/com.taiyuuki.iam/skins/`，
  Windows 是 `%APPDATA%\com.taiyuuki.iam\skins\`），再加上配置文件 `skinDirs` 里列的目录。
- **目录名就是皮肤的名字**：每个子目录是一套皮肤，里面有 `skin.json` 才算。名字只能用字母、数字、点、下划线、连字符，不能以点开头。
- **和内置的重名时用内置的**。`default` 是兜底，不能被覆盖。清单不合法的皮肤会被跳过，原因打在日志里。
- 以点开头的文件和目录不读。一套皮肤最多 200 个文件、20 MB。
- 文件由 Rust 读进来交给前端，图片变成 blob 地址。

```sh
pnpm skin where              # 皮肤目录在哪
pnpm skin new <名字>         # 新建一套皮肤：一个不依赖图片、能直接用的最小模板
pnpm skin dev <名字>         # 开发一套皮肤，见下
```

`pnpm skin dev <名字>` 做这些事：

- 以开发模式启动。**不管配置文件里写的是哪套皮肤，都用这套**，也不改配置文件。
- 盯着这套皮肤的目录：任何文件改了，面板就重新加载，输入和选中的那一项留着。
  这台 Mac 上从存盘到重新挂载完成大约 200 毫秒，其中 150 毫秒是刻意等的（存一次盘常常连着来好几个事件）。
- 改到一半的模板挂不上时，面板保持原样，原因打在日志里，改好了自动换上。
- 自动打开 devtools；面板不随失焦收起，因为改文件要切到编辑器里去。

它和 `pnpm tauri dev` 一样会覆盖 `src-tauri/target/debug/iam`，跑完之后要跑冒烟测试得先重新构建。
皮肤放在 `skinDirs` 里的别的目录时，脚本找不到它，直接带上环境变量启动：`IAM_SKIN_DEV=<名字> pnpm exec tauri dev`。

## 代码结构

```
src/
  engine/          皮肤引擎
    skin.ts        皮肤包的格式、加载、校验（样式里的 @import 也在这里展开）
    render.ts      运行时编译皮肤模板并挂载
    hitMask.ts     按 data-hit 元素算命中掩码
    index.ts       引擎（createEngine）：把皮肤、状态、窗口接在一起，换肤、量高度、交掩码，管出入场的流程
    motion.ts      出入场动画：看皮肤里还有没有东西在动
    bridge.ts      和 Rust 打交道的接口 Bridge，以及走 Tauri 的那一个实现
    inspect.ts     皮肤体检：找出写皮肤时容易踩的坑
    issues.ts      把皮肤的问题显示在面板底部
    hitOverlay.ts  命中区叠加
  shape/          形状生成器的核心，全是纯函数：排版、画图、出样式、PNG 编码。命令行和以后的皮肤编辑器共用
  launcher/        和皮肤无关的启动器逻辑
    state.ts       状态和动作（createLauncher）：皮肤模板里的 launcher 就是它返回的那个对象
    context.ts     功能模块从这里拿到启动器（provide / inject）
    commands.ts    输入 -> 结果；现在有切换皮肤、网页搜索、算式、链接、退出
    calculator.ts  算式解析
    keyboard.ts    方向键、回车、Esc
    platform.ts    现在是什么系统
    *.test.ts      和源文件放在一起的测试（pnpm check）
  modules/         功能模块：LauncherInput.vue、ResultList.vue
src-tauri/src/
  lib.rs           命令、全局快捷键注册
  panel.rs         面板的显示 / 收起（离场动画放完才真的藏起来）、摆到光标所在的显示器
  click_through.rs 按命中掩码切换“忽略鼠标事件”的轮询线程（离场动画期间一律穿透）
  input_source.rs  macOS 上切换输入法
  skins.rs         外部皮肤：列出来、读进来；开发皮肤时盯着目录
  config.rs        配置文件
scripts/
  gen-skin-images.mjs   按 skins/*/shapes.json 生成皮肤用的异形图和 shapes.css
  skin.mjs              pnpm skin：新建皮肤、开发皮肤（热重载）
  macos-smoke.sh        macOS 上的冒烟测试
  macos-tool.swift      测试用的工具：模拟按键、读窗口状态、合成点击、截屏
  macos-backdrop.swift  测试用的棋盘格窗口
  windows-smoke.sh      Windows 上的冒烟测试，用 bash 跑（在 Git Bash 里）
  windows-smoke.cmd     从 PowerShell 或 cmd 启动上面这个脚本：找 Git 自带的 bash 来执行它
  windows-tool.cs       和 macos-tool.swift 对应的工具，另外负责启动、结束进程
  windows-backdrop.cs   和 macos-backdrop.swift 对应的棋盘格窗口
  win-check/            不开 Windows 时，检查上面两个 .cs 能不能编译
docs/
  plan.md               开发计划
verification/           最近一次冒烟测试的截图和输出
```

## 冒烟测试测了什么

`scripts/macos-smoke.sh` 会真的启动面板和一个棋盘格窗口，从进程外面模拟按键和点击。在 macOS 上的结果：

| 检查项 | 结果 |
| --- | --- |
| 快捷键唤出：面板在屏幕上、是前台应用、焦点在搜索框里 | 通过 |
| 输入即筛选：算式、网页搜索、网址、无匹配 | 通过 |
| 方向键上下选择、回车执行 | 通过 |
| 回车切换皮肤：窗口宽度跟着变、面板保持居中、不被收起 | 通过 |
| split 皮肤的点击穿透：圆角外、两个形状之间的空隙穿透；输入框、只靠图片判定的圆标、结果项由面板接收 | 通过 |
| 默认皮肤的点击穿透：圆角外、缺口、阴影穿透；搜索框、页脚由面板接收 | 通过 |
| Esc 收起，之后连续 8 次采样面板都不在屏幕上 | 通过 |
| 输入法：唤出后切到英文键盘，收起后切回拼音 | 通过 |
| 唤出的过程中没有出现几乎纯色的一帧（5 个周期，141 帧） | 通过，但精度有限，见下 |

耗时（这台机器上）：应用收到快捷键之后，摆放、显示、聚焦一共 9–10 毫秒；
从按键到面板出现在屏幕上，外部量到的是 57–68 毫秒，其中包含模拟按键自己的 20 毫秒间隔和约 11 毫秒的截帧间隔。

运行测试会移动鼠标、模拟键盘，期间不要操作。它会临时改配置文件里的皮肤，结束时恢复原样。

Windows 上的 `scripts/windows-smoke.sh` 流程和检查项都一样，只有输入法的两项改成只记录、不判定。从 PowerShell 启动，
顺便把输出存成文件：

```powershell
[Console]::OutputEncoding = [Text.Encoding]::UTF8    # 输出是 UTF-8，不设的话存下来的中文会乱码
.\scripts\windows-smoke.cmd 2>&1 | Tee-Object win-smoke.txt
```

在 Windows 11（内部版本 26300）、150% 缩放上，31 项全部通过（最近一次是在皮肤体检那一步之后）。和 macOS 上不一样、值得记下的几处：

- **应用名下除了面板还有一个窗口**：tao 在主线程上建的一个 22×22 的辅助窗口，贴在屏幕左上角，透明、不接鼠标。
  “应用名下没有别的窗口”那一项把它按窗口类名排除了。
- **输入法**：面板唤出、收起前后，键盘布局都没变（`08040804`，中文）。iAm 在 Windows 上不切输入法。
- **耗时**：应用收到快捷键之后，摆放、显示、聚焦一共 36 毫秒（macOS 上是 9–10）；从按键到面板出现在屏幕上是 73–74 毫秒。
- **闪屏**：5 个周期 210 帧，平均每帧 7 毫秒，面板出现之后没有几乎纯色的帧。
- **冒烟测试里应用一启动就是前台应用**：输出里面板还藏着的时候，“前台应用”就已经是 iam 了，键盘焦点在面板里。
  手测正常启动时不会抢走别的窗口的键盘焦点；测试里会，多半是工具启动它的方式造成的（没有深究）。

Windows 上还没测的：

- **M1 最后三步**：出入场动画（收起的流程、离场时点击穿透、快捷键打断）、形状生成器改了皮肤样式、第三套皮肤，都还没有在 Windows 上跑过。
  前两套皮肤在 Windows 上的冒烟测试，是在这些改动之前跑的。
- 100% 和 200% 的缩放（只跑过 150%）。
- 中文输入法下的实际输入。冒烟测试打字是按 Unicode 注入的，不经过输入法，所以“在面板里按字母会不会进输入法的组词框”要用手试。

## 单元测试

`pnpm check` 先跑类型检查（`vue-tsc --noEmit`），再跑单元测试（vitest）。测试文件和源文件放在一起，测的都是不用开窗口就能验的纯函数：

- 算式的识别和求值：先乘除后加减、乘方右结合、括号、一元负号；电话号码和小数不算。
- 输入怎么变成结果：算式、网址、各个搜索引擎；按匹配的准确度排序；有输入时最多 8 条。
- 命中掩码的几何部分：九宫格的逆映射、`border-image-slice` 和 `border-image-width` 的写法怎么解析、圆角矩形、游程编码。
- 皮肤包：清单校验的每一种报错、资源路径的改写、加载失败的原因、样式里 `@import` 的展开（嵌套、循环引用、文件没有）。另外会检查每套内置皮肤：
  清单合法、必填的模块都在、引用的图片都在、`shapes.css` 和按 `shapes.json` 重新生成的一致。
- 形状生成器（`shape.test.ts`）：按内置皮肤的描述重新生成的 PNG 和仓库里的逐字节一样，切片值和以前手抄进 CSS 的一致；形状之内是实体、形状之外只剩阴影。
- 出入场动画（`motion.test.ts` 和引擎测试里）：哪些动画算“正在放”，预算用完时算不算被截断；面板藏着的时候量布局会先把皮肤摆成完全显示的样子；
  离场的流程、离场途中再唤出、体检的三种结论。真实的动画效果和时序靠真机上的连拍截图，不在这些测试里。
- 引擎本身（`engine.test.ts`）：用假的 bridge 在 happy-dom 里把皮肤真的挂起来，从外面打字、按键，测换肤、回退、设置项、摆放方式。
  布局相关的部分只验证“调了、参数对”，真实的布局靠冒烟测试。
- 皮肤体检里不用看布局的部分（`inspect.test.ts`）：标签配对、元素有多大比例落在命中区域里。
  要看布局的那几项没法在这里测，有没有误报要靠真实运行：内置的两套皮肤启动时，日志里不该出现“皮肤问题”。

## 已知的限制

- **Windows 上只跑过 150% 缩放。** 100%、200%、多显示器都没有测。
- **Windows 上不切输入法。** macOS 上唤出时会切到英文键盘、收起时切回去；Windows 上没有做这件事，中文输入法下的实际输入也没有测过（冒烟测试打字是按 Unicode 注入的，不经过输入法）。
- **离场动画期间键盘焦点还在面板上**：按 Esc 收起之后、窗口真的藏起来之前（预算最长 250 毫秒），打的字会丢。点别处收起的不受影响，那时焦点已经不在面板上了。`leave` 是 0 的皮肤（两套旧的内置皮肤都是）没有这件事。
- **第一次唤出后，面板偶尔停在没画完的画面上**：下面的卡片缺一块、文字是花的，一直不变。
  在大约一百次“启动后第一次唤出”里出现了 7 次，全部是有人正在操作这台 Mac 的时候；没人的时候 90 次都没有出现。
  原因还没查清，也还没有稳定复现的办法。见到的话，告诉我是怎么操作的。
- **外部皮肤的文件是一次性全读进来的**，图片很多或者很大时加载会慢（上限 200 个文件、20 MB）。
- **结果最多显示 8 条**（皮肤可以用 `resultLimit` 改），皮肤要保证放得下。超出 `maxHeight` 的部分会被裁掉。
- **点击穿透有一个十几毫秒的时间窗**：光标刚出轮廓就点击，点击会被面板的透明部分吃掉。原因和数据见 `../tauri-irregular-edge`。
- **闪屏测试的精度有限**：每帧大约 12 毫秒，比这更短的闪可能漏掉。
- Retina 屏幕、多显示器、不同缩放比例之间移动窗口，都没有测。
