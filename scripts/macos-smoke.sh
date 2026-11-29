#!/bin/sh
# macOS 上的冒烟测试：真的把启动器跑起来，从进程外面模拟按键和点击，检查它的反应。
#
# 用法：pnpm exec tauri build --debug --no-bundle && scripts/macos-smoke.sh
#
# 运行时会启动面板应用和一个棋盘格窗口（摆在面板正后方，用来确认点击有没有穿透），
# 并且会移动鼠标、模拟键盘。期间不要动鼠标键盘。需要 Xcode（编译小工具）、
# 辅助功能和屏幕录制权限（合成按键、截屏）。
#
# 测试会动三样东西，结束时都会恢复原样：
#   - 配置文件里的皮肤：测试要从默认皮肤开始，所以先备份、改成默认，结束后把备份放回去
#   - 输入法：面板显示时会切到英文键盘，应用万一中途崩了就来不及切回去，所以结束时兜底切回
#   - 截图和日志：覆盖 verification/ 下的 smoke-* 文件
set -u
cd "$(dirname "$0")/.."

APP=src-tauri/target/debug/iam
BUILD=src-tauri/target/smoke
OUT=verification
LOG=$OUT/app.log          # 面板应用的输出
BACKDROP_LOG=$OUT/backdrop.log  # 棋盘格窗口的输出
CONFIG="$HOME/Library/Application Support/com.taiyuuki.iam/config.json"
CONFIG_BACKUP=$BUILD/config.backup.json

[ -x "$APP" ] || { echo "先编译：pnpm exec tauri build --debug --no-bundle"; exit 1; }
mkdir -p "$BUILD" "$OUT"

# 按 macOS 13 作为目标编译，不用管新系统上被标成弃用的截屏接口
TARGET="$(uname -m)-apple-macos13.0"
swiftc -O -target "$TARGET" -module-cache-path "$BUILD/cache" scripts/macos-tool.swift -o "$BUILD/tool" || exit 1
swiftc -O -target "$TARGET" -module-cache-path "$BUILD/cache" scripts/macos-backdrop.swift -o "$BUILD/backdrop" || exit 1
TOOL="$BUILD/tool"
# 没有权限的话，后面每一项都会失败，还不说为什么。所以一开始就查
if ! "$TOOL" permissions; then
  echo "缺少权限。合成按键和点击要“辅助功能”，截屏要“屏幕录制”，在“系统设置 → 隐私与安全性”里打开。
权限跟着启动这个脚本的应用走：从哪个终端（或编辑器）里跑的，就给那个应用打开；也可以直接给 $BUILD/tool 打开。"
  exit 1
fi
INPUT_AT_START=$("$TOOL" input-source)
CONFIG_EXISTED=0

APP_PID=
BACKDROP_PID=
cleanup() {
  [ -n "$BACKDROP_PID" ] && kill "$BACKDROP_PID" 2>/dev/null
  [ -n "$APP_PID" ] && kill "$APP_PID" 2>/dev/null
  [ "$CONFIG_EXISTED" -eq 1 ] && mv -f "$CONFIG_BACKUP" "$CONFIG" 2>/dev/null
  [ -n "${INPUT_AT_START:-}" ] && [ -x "$TOOL" ] && [ "$("$TOOL" input-source)" != "$INPUT_AT_START" ] && "$TOOL" input-source "$INPUT_AT_START"
}
trap cleanup EXIT INT TERM

wait_for() {  # wait_for <文件> <内容>
  for _ in $(seq 1 80); do grep -q "$2" "$1" 2>/dev/null && return 0; sleep 0.25; done
  echo "等不到 $1 里出现“$2”。目前的内容："; cat "$1"; exit 1
}
lines() { wc -l < "$1" | tr -d ' '; }
since() { tail -n +$(($2 + 1)) "$1"; }

FAILURES=0
# check <0 表示通过> <说明>
check() {
  if [ "$1" -eq 0 ]; then echo "ok   $2"; else FAILURES=$((FAILURES + 1)); echo "FAIL $2"; fi
}
# check_found <找到的行数> <说明>：至少找到一行才算通过。用来检查“日志里出现了某一行的”
check_found() {
  if [ "$1" -ge 1 ]; then echo "ok   $2"; else FAILURES=$((FAILURES + 1)); echo "FAIL $2"; fi
}

# ---- 面板状态 ----
# 面板正显示着、并且是前台应用
shown() {
  [ "$PANEL_ON" -eq 1 ] && [ "$FRONT_MINE" -eq 1 ]
}
# 下面两个给 check 用：0 表示符合预期
panel_shown() { if shown; then echo 0; else echo 1; fi; }
# 面板收起了，并且应用还活着
panel_hidden() { if shown; then echo 1; elif [ "$ALIVE" -eq 1 ]; then echo 0; else echo 2; fi; }

# 读一次面板的状态：PANEL_ON、FRONT_MINE、FRONT_NAME、INPUT、OTHER、ALIVE，以及面板的位置和尺寸
state() {
  state_text=$("$TOOL" info "$APP_PID")
  PANEL_ON=$(printf '%s\n' "$state_text" | grep -c "面板：在屏幕上")
  FRONT_MINE=$(printf '%s\n' "$state_text" | grep -c "（就是面板应用）")
  FRONT_NAME=$(printf '%s\n' "$state_text" | sed -n 's/^前台应用：\(.*\)$/\1/p')
  INPUT=$(printf '%s\n' "$state_text" | sed -n 's/^当前输入法：\(.*\)$/\1/p')
  OTHER=$(printf '%s\n' "$state_text" | sed -n 's/^其他窗口：\([0-9]*\).*/\1/p')
  geometry=$(printf '%s\n' "$state_text" | sed -n 's/^面板：在屏幕上 (\([0-9]*\),\([0-9]*\)) \([0-9]*\)x\([0-9]*\).*/\1 \2 \3 \4/p')
  set -- $geometry
  PANEL_X=${1:-0} PANEL_Y=${2:-0} PANEL_W=${3:-0} PANEL_H=${4:-0}
  # 应用进程还在不在。不在了就是崩溃了：面板没了不能算“收起了”
  kill -0 "$APP_PID" 2>/dev/null && ALIVE=1 || ALIVE=0
}

# 应用崩了就停下来，后面的测试没有意义
alive_or_stop() {
  if [ "$ALIVE" -ne 1 ]; then
    echo "FAIL 应用进程已经不在了（崩溃了），后面的测试不作了数"
    echo "----- 应用日志的最后几行 -----"
    tail -n 6 "$LOG" | sed 's/^\[ui\] t=+ *\([0-9.]*\)ms unix=[0-9]* /\1ms  /'
    FAILURES=$((FAILURES + 1))
    exit "$FAILURES"
  fi
}

show_panel() {  # 按快捷键唤出面板，等它稳定
  "$TOOL" hotkey
  sleep 0.7
  state
  alive_or_stop
  # 面板显示着的时候，应用名下不该有别的窗口。输入法切换时系统弹的“A”提示就属于这种，会压在皮肤上
  check "${OTHER:-0}" "唤出后应用名下除了面板没有别的窗口在屏幕上"
}

# 面板已经显示着就什么都不做，没有才唤出
ensure_shown() {
  state
  if [ "$(panel_shown)" -ne 0 ]; then show_panel; fi
}

# 把输入框里的字删干净：clear_input <字符数>
clear_input() {
  for _ in $(seq 1 "$1"); do "$TOOL" key delete; done
  sleep 0.25
}

# 在面板内的某个逻辑像素上点一下。
# through 是 1 表示这一点应该穿透到棋盘格窗口，0 表示应该由面板接收
click_at() {  # click_at <说明> <x> <y> <through>
  local label=$1 x=$2 y=$3 through=$4 from_backdrop got
  if [ "$PANEL_ON" -ne 1 ]; then
    FAILURES=$((FAILURES + 1)); echo "FAIL ${label}：面板不在屏幕上，没有点击"; return
  fi
  echo "     点击 ${label}：面板内 (${x},${y}) -> 屏幕上 ($((PANEL_X + x)),$((PANEL_Y + y)))"
  from_backdrop=$(lines "$BACKDROP_LOG")
  "$TOOL" click $((PANEL_X + x)) $((PANEL_Y + y))
  sleep 0.5
  state
  alive_or_stop
  got=$(since "$BACKDROP_LOG" "$from_backdrop" | grep -c "^click")
  if [ "$through" -eq 1 ]; then
    # 必须真的落到棋盘格窗口上才算数：面板没了不算（应用崩了面板也会没）
    check "$([ "$got" -ge 1 ] && [ "$(panel_hidden)" -eq 0 ] && echo 0 || echo 1)" "${label}：点击穿过去落到了棋盘格窗口上，面板因为失焦收起（收到 ${got} 次）"
  else
    check "$([ "$got" -eq 0 ] && [ "$(panel_shown)" -eq 0 ] && echo 0 || echo 1)" "${label}：面板自己接收了点击，还显示着"
  fi
}

# 输入一段文字，检查日志里是不是出现了期望的那一行“列表”：expect_list <字符数> <期望> <说明> <文字>
expect_list() {
  local from
  from=$(lines "$LOG")
  "$TOOL" type "$4"
  sleep 0.5
  check_found "$(since "$LOG" "$from" | grep -c "^.*list: $2")" "$3"
  clear_input "$1"
}

# ---- 启动 ----
# 从默认皮肤开始测。先备份用户自己的配置
if [ -f "$CONFIG" ]; then CONFIG_EXISTED=1; cp "$CONFIG" "$CONFIG_BACKUP"; fi
mkdir -p "$(dirname "$CONFIG")"
printf '{\n  "skin": "default"\n}\n' > "$CONFIG"

"$APP" > "$LOG" 2>&1 &
APP_PID=$!
# `pnpm tauri dev` 和构建写的是同一个文件。拿到的是开发模式的二进制的话，前端要从 Vite 加载，每一项都会失败
sleep 0.5
if grep -q "开发模式" "$LOG" 2>/dev/null; then
  echo "src-tauri/target/debug/iam 是开发模式的二进制（跑过 pnpm tauri dev 之后就是这样），冒烟测试用不了它。先运行：
  pnpm exec tauri build --debug --no-bundle"
  exit 1
fi
wait_for "$LOG" "ready：皮肤"
echo "启动：$(grep "ready：皮肤" "$LOG" | sed 's/^.*ready：/ready：/')"

"$TOOL" info "$APP_PID"
state
check "$PANEL_ON" "刚启动时面板不在屏幕上"
# 输入法的两项检查是针对“用中文输入法时唤出面板”做的。现在用的是别的输入法的话，这两项检查说明不了问题
if [ "$INPUT" = "com.apple.inputmethod.SCIM.ITABC" ]; then
  echo "     现在的输入法是简体拼音，第 1、6 节里的输入法检查就是针对它做的"
else
  echo "     注意：现在的输入法不是简体拼音（${INPUT}），第 1、6 节里的输入法检查说明不了问题"
fi

# 棋盘格窗口要先于面板显示：它一出现就会抢走前台，面板跟着失焦收起。它是普通窗口，面板置顶，所以面板会盖在它上面
"$BUILD/backdrop" 160 60 1600 960 > "$BACKDROP_LOG" 2>&1 &
BACKDROP_PID=$!
sleep 1.5

# ---- 1. 快捷键唤出 ----
echo
echo "== 1. 快捷键唤出 =="
FRONT_BEFORE=$FRONT_NAME
INPUT_BEFORE=$INPUT
ensure_shown
check "$(panel_shown)" "按快捷键之后面板在屏幕上，并且是前台应用（之前的前台应用：${FRONT_BEFORE}）"
grep -E "show：|shown：" "$LOG" | sed 's/^\[ui\] t=+ *\([0-9.]*\)ms unix=[0-9]* /\1ms  /'
check_found "$(printf '%s' "${INPUT}" | grep -c '^com.apple.keylayout')" "面板唤出后输入法切到了英文键盘（${INPUT_BEFORE} -> ${INPUT}）"
DEFAULT_CENTER=$((PANEL_X + PANEL_W / 2))
"$TOOL" shot "$APP_PID" "$OUT/smoke-default.png" > /dev/null && echo "截图：$OUT/smoke-default.png"

# ---- 2. 输入 ----
echo
echo "== 2. 输入即筛选 =="
# 日志里的“列表”一行只记每一项的标题：选中的序号 | 标题 | 标题……
expect_list 5 "0 | = 408" "算式 12*34 的结果" "12*34"
expect_list 7 "0 | tauri" "g tauri：一项 Google 搜索" "g tauri"
expect_list 11 "0 | example.com" "网址：一项打开链接" "example.com"
expect_list 4 "0 | $" "随便输入几个字：没有匹配的结果" "zzzz"

# ---- 3. 方向键、回车、切换皮肤 ----
echo
echo "== 3. 方向键和回车 =="
from=$(lines "$LOG")
"$TOOL" type "skin"; sleep 0.4
"$TOOL" key down; sleep 0.25
check_found "$(since "$LOG" "$from" | grep -c "list: 1 | 切换皮肤")" "输入 skin、按一次向下，选中的是第二项"
"$TOOL" key up; sleep 0.25
check_found "$(since "$LOG" "$from" | grep -c "list: 0 | 切换皮肤")" "再按一次向上，选中的回到第一项"
"$TOOL" key down; sleep 0.25
switch_mark=$(lines "$LOG")
"$TOOL" key return; sleep 1.2
state
alive_or_stop
check_found "$(since "$LOG" "$switch_mark" | grep -c "skin：split")" "按回车执行第二项“切换皮肤”：换到了 split 皮肤"
check "$(shown && [ "$PANEL_W" -eq 440 ] && echo 0 || echo 1)" "窗口宽度跟着皮肤变成 440，面板没有被收起（切换皮肤是留在原地的命令）"
check "$([ $((PANEL_X + PANEL_W / 2)) -eq "$DEFAULT_CENTER" ] && echo 0 || echo 1)" "换皮肤之后面板还是居中的（中心位置没变）"
"$TOOL" shot "$APP_PID" "$OUT/smoke-split.png" > /dev/null && echo "截图：$OUT/smoke-split.png"

# ---- 4. 点击穿透（split 皮肤）----
echo
echo "== 4. split 皮肤的点击穿透 =="
click_at "搜索条的圆角外" 4 4 1
ensure_shown
click_at "搜索条和结果卡片之间的空隙" 220 83 1
ensure_shown
click_at "搜索条里的输入框" 220 50 0
ensure_shown
# 搜索条最左边的圆标：不在输入框上，也没有别的交互元素，是不是实体全看皮肤图的 alpha。
# 搜索条的图左右各有 30px 透明边距，可见的本体从 x=60 开始
click_at "搜索条的圆标（只靠图片判定为实体）" 66 50 0
switch_back=$(lines "$LOG")
click_at "结果卡片上的第一项（会执行它：切回默认皮肤）" 220 130 0
check_found "$(since "$LOG" "$switch_back" | grep -c "skin：default")" "点在结果上会执行：切回了默认皮肤"

# ---- 5. 点击穿透（默认皮肤）----
echo
echo "== 5. 默认皮肤的点击穿透 =="
ensure_shown
if [ "$PANEL_W" -ne 552 ]; then
  echo "FAIL 现在用的不是默认皮肤（窗口宽度 ${PANEL_W}），这一节没法测"
  FAILURES=$((FAILURES + 1))
  exit "$FAILURES"
fi
click_at "左上角圆角外" 4 4 1
ensure_shown
click_at "右侧的缺口里" 506 70 1
ensure_shown
click_at "本体正下方的阴影" 336 $((PANEL_H - 54)) 1
ensure_shown
click_at "搜索框" 200 76 0
# 页脚没有交互元素，是不是实体全看皮肤图的 alpha
click_at "页脚（只靠图片判定为实体）" 336 $((PANEL_H - 66 - 23)) 0

# ---- 6. Esc 收起 ----
echo
echo "== 6. Esc 收起 =="
# 按 Esc 之后连续采样：面板应该在第一次采样之前就已经消失，并且一直是消失的
"$TOOL" key escape
hidden_samples=0
for _ in 1 2 3 4 5 6 7 8; do
  sleep 0.15
  state
  [ "$PANEL_ON" -eq 0 ] && hidden_samples=$((hidden_samples + 1))
done
check "$((8 - hidden_samples))" "按 Esc 之后面板一直不在屏幕上（8 次采样里 ${hidden_samples} 次是收起的）"
[ -n "$FRONT_NAME" ] && echo "     收起之后的前台应用：${FRONT_NAME}"
check "$([ "${INPUT}" = "${INPUT_BEFORE}" ] && echo 0 || echo 1)" "收起之后输入法切回了原来的（现在是 ${INPUT}）"

# ---- 7. 唤出时有没有闪 ----
echo
echo "== 7. 唤出时有没有闪 =="
ensure_shown
"$TOOL" flash "$APP_PID"
check $? "唤出的过程中没有出现几乎纯色的一帧（5 个周期）"

echo
if [ "$FAILURES" -eq 0 ]; then echo "全部通过"; else echo "有 $FAILURES 项没通过"; fi
exit "$FAILURES"
