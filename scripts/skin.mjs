// 皮肤的开发工具。
//
//   pnpm skin dev <名字>    开发一套皮肤：以开发模式启动程序，盯着这套皮肤，文件一改就重新挂载。
//                           自动打开 devtools，面板不随失焦收起；配置文件不动，这段时间用的皮肤固定是这一套。
//   pnpm skin new <名字>    在外部皮肤目录里新建一套皮肤（从最小的模板开始），并打印它在哪
//   pnpm skin where         外部皮肤目录在哪
//
// 这几个命令只认默认的外部皮肤目录（配置目录下的 skins/）。皮肤放在配置文件 skinDirs 里的别的目录时，
// 直接带上环境变量启动：IAM_SKIN_DEV=<名字> pnpm exec tauri dev

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";

const USAGE = `用法：
  pnpm skin dev <名字>     开发一套皮肤：文件一改就重新挂载
  pnpm skin new <名字>     新建一套外部皮肤
  pnpm skin where          外部皮肤目录在哪
`;

/** 默认的外部皮肤目录：配置目录下的 skins/。和 Rust 那边（src-tauri/src/skins.rs 的 dirs）保持一致 */
function skinsDir() {
  const home = homedir();
  if (platform() === "darwin") return join(home, "Library", "Application Support", "com.taiyuuki.iam", "skins");
  if (platform() === "win32") return join(process.env.APPDATA ?? join(home, "AppData", "Roaming"), "com.taiyuuki.iam", "skins");
  return join(process.env.XDG_CONFIG_HOME ?? join(home, ".config"), "com.taiyuuki.iam", "skins");
}

/** 皮肤名就是目录名：只能用字母、数字、点、下划线、连字符，不能以点开头。和 Rust 那边的规则一致 */
function isValidName(name) {
  return /^[A-Za-z0-9._-]+$/.test(name) && !name.startsWith(".");
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function dev(name) {
  const dir = join(skinsDir(), name);
  if (!existsSync(join(dir, "skin.json"))) {
    fail(`外部皮肤目录里没有 ${name}（看了 ${dir}）。新建一套：pnpm skin new ${name}`);
  }
  console.log(`开发皮肤 ${name}：${dir}`);
  console.log("改这个目录里的任何文件，面板都会重新加载。按 Ctrl+C 结束。\n");
  // IAM_SKIN_DEV：Rust 看到它就盯着这套皮肤的目录，前端收到通知就重新加载
  const child = spawn("pnpm exec tauri dev", { stdio: "inherit", shell: true, env: { ...process.env, IAM_SKIN_DEV: name } });
  child.on("exit", (code) => process.exit(code ?? 1));
}

/** 新建一套皮肤要的三个文件。是一套能直接用、尽量小的皮肤：形状全用 CSS 画，不需要图片 */
const TEMPLATE = {
  "skin.json": (name) => `{
  "name": ${JSON.stringify(name)},
  "title": ${JSON.stringify(name)},
  "version": "0.0.1",
  "engine": 1,
  "window": { "width": 520, "minHeight": 200, "maxHeight": 560, "placement": "top", "topRatio": 22 },
  "resultLimit": 8,
  "hitThreshold": 0.5,
  "transitions": { "enter": 0, "leave": 0 },
  "settings": [{ "key": "accent", "label": "强调色", "type": "color", "default": "#7cb2ff" }],
  "surfaces": { "main": { "template": "main.html", "style": "main.css" } }
}
`,
  "main.html": `<!--
  皮肤的模板：一个 Vue 模板，必须只有一个根元素。根元素的高度跟着内容走，窗口的高度就是从它量出来的。
  <launcher-input>（搜索框）和 <result-list>（结果列表）必须有；放在哪、长什么样由这个皮肤决定。
  模板里可以通过 launcher 读到状态（launcher.query、launcher.items…），也可以调它的动作（launcher.hide()）。
-->
<div class="skin" data-hit>
  <div class="search">
    <span class="mark" aria-hidden="true">✦</span>
    <launcher-input placeholder="搜索，或者输入算式" />
  </div>

  <result-list>
    <!-- 按类型的插槽：只给算式的结果换一种样子。别的不写，用引擎自带的 -->
    <template #item-calc="{ item }"><span class="calc">{{ item.title }}</span></template>
    <template #empty>没有找到“{{ launcher.query }}”</template>
  </result-list>
</div>
`,
  "main.css": `/*
  皮肤的样子。能用的变量：
    --launcher-width        清单里的 window.width
    --skin-<key>            清单里 settings 声明的设置项（这里是 --skin-accent），用户改过的值会跟着变
  引擎给的类名：.launcher-input（搜索框）、.result-item（一条结果，选中时带 data-selected）、
  .result-empty（没有结果时的那一条）
*/

.skin {
  box-sizing: border-box;
  width: var(--launcher-width);
  padding: 12px 16px 10px;
  border-radius: 18px;
  background: rgb(22 24 31 / 0.92);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.08);
  color: #eef1f8;
  font: 14px/1.4 system-ui, -apple-system, "PingFang SC", sans-serif;
}

.search {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 44px;
}

.mark {
  flex: none;
  color: var(--skin-accent, #7cb2ff);
  font-size: 16px;
}

.launcher-input {
  font-size: 17px;
  caret-color: var(--skin-accent, #7cb2ff);
}

.launcher-input::placeholder {
  color: #8b93a7;
}

.launcher-input::selection {
  background: var(--skin-accent, #7cb2ff);
  color: #fff;
}

.result-item {
  height: 40px;
  padding: 0 10px;
  border-radius: 10px;
}

.result-item[data-selected] {
  background: rgb(255 255 255 / 0.1);
}

.result-item-icon {
  flex: none;
  width: 20px;
  color: var(--skin-accent, #7cb2ff);
}

.calc {
  font-size: 20px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.result-empty {
  padding: 12px 10px;
  color: #8b93a7;
}
`,
};

function create(name) {
  const dir = join(skinsDir(), name);
  if (existsSync(dir)) fail(`${dir} 已经有了`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "skin.json"), TEMPLATE["skin.json"](name));
  writeFileSync(join(dir, "main.html"), TEMPLATE["main.html"]);
  writeFileSync(join(dir, "main.css"), TEMPLATE["main.css"]);
  console.log(`新建了一套皮肤：${dir}`);
  console.log(`接下来：pnpm skin dev ${name}`);
}

const [command, argument] = process.argv.slice(2);
if (command === "where" || command === "dev" || command === "new") {
  if (!argument && command !== "where") fail(`少了皮肤的名字。\n\n${USAGE}`);
  if (argument && !isValidName(argument)) {
    fail(`皮肤名只能用字母、数字、点、下划线、连字符，不能以点开头（它是目录名）：${argument}`);
  }
  if (command === "where") console.log(skinsDir());
  if (command === "dev") dev(argument);
  if (command === "new") create(argument);
} else {
  console.error(USAGE);
  process.exit(64);
}
