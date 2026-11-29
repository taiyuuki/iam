#!/bin/sh
# Windows 上的冒烟测试：真的把启动器跑起来，从进程外面模拟按键和点击，检查它的反应。
# 流程和检查项都和 scripts/macos-smoke.sh 一样，只有“输入法”相关的两处不同（第 1、6 节）：
# Windows 上 iAm 现在不切输入法，那两处只记录、不判定。
#
# 用法：先 pnpm exec tauri build --debug --no-bundle，再在 Git Bash 里跑 scripts/windows-smoke.sh。
# 在 PowerShell 或 cmd 里用 scripts\windows-smoke.cmd 启动，它会找到 Git 自带的 bash 来执行这个脚本。
#
# 这个脚本要用 bash 跑（PowerShell 跑不了它）。运行时会启动面板应用和一个棋盘格窗口（摆在面板正后方，用来确认点击有没有穿透），
# 并且会移动鼠标、模拟键盘。期间不要动鼠标键盘。
# 测试工具用系统自带的 .NET Framework 编译，不用另装 SDK。
#
# 测试会动两样东西，结束时都会恢复原样：
#   - 配置文件里的皮肤：测试要从默认皮肤开始，所以先备份、改成默认，结束后把备份放回去
#   - 截图和日志：覆盖 verification/ 下的 win-smoke-* 文件
#
# Windows 上有几个坑（在 tauri-irregular-edge 里踩过）：
#   - Git Bash 的 $! 可能只是一个中间等待进程的号，kill 也结束不了真正的程序。
#     所以应用和棋盘格窗口都由工具启动（launch），也由工具关（stop）
#   - 老版 csc 不认路径里的正斜杠，-out 之类带冒号的选项要写在源文件名前面
#   - .sh 必须是 LF 换行（.gitattributes 保证了这一点），CRLF 的话 Git Bash 跑不起来
set -u
cd "$(dirname "$0")/.."

case "$(uname -s)" in
  MINGW*|MSYS*) ;;
  *) echo "这个脚本要用 Git Bash 跑（在 PowerShell 里用 scripts\\windows-smoke.cmd 启动）；macOS 用 scripts/macos-smoke.sh"; exit 64 ;;
esac

APP=src-tauri/target/debug/iam.exe
BUILD=src-tauri/target/smoke
OUT=verification
LOG=$OUT/win-smoke-app.log                # 面板应用的输出
BACKDROP_LOG=$OUT/win-smoke-backdrop.log  # 棋盘格窗口的输出
# 配置文件在 %APPDATA%\com.taiyuuki.iam 下
CONFIG="$(cygpath -u "$APPDATA")/com.taiyuuki.iam/config.json"
CONFIG_BACKUP=$BUILD/config.backup.json

[ -f "$APP" ] || { echo "先编译：pnpm exec tauri build --debug --no-bundle"; exit 1; }
mkdir -p "$BUILD" "$OUT"

# 测试工具用系统自带的 .NET Framework 编译。
# 老版 csc 不认路径里的正斜杠（会把目录部分丢掉），-out 之类带冒号的选项还要写在源文件名前面，所以路径都转成 Windows 的写法
CSC="$(cygpath -u "$WINDIR")/Microsoft.NET/Framework64/v4.0.30319/csc.exe"
[ -f "$CSC" ] || { echo "找不到 .NET Framework 自带的 csc：$CSC"; exit 1; }
"$CSC" -nologo -codepage:65001 -r:System.Drawing.dll "-out:$(cygpath -w "$PWD/$BUILD")\\tool.exe" "$(cygpath -w "$PWD/scripts/windows-tool.cs")" || exit 1
"$CSC" -nologo -codepage:65001 -target:winexe -r:System.Drawing.dll -r:System.Windows.Forms.dll \
  "-out:$(cygpath -w "$PWD/$BUILD")\\backdrop.exe" "$(cygpath -w "$PWD/scripts/windows-backdrop.cs")" || exit 1
TOOL="$BUILD/tool"
BACKDROP="$BUILD/backdrop.exe"
INPUT_AT_START=$("$TOOL" input-source) || INPUT_AT_START=
CONFIG_EXISTED=0

APP_PID=
cleanup() {
  # 应用和棋盘格窗口都是工具启动的，也由它来关
  [ -n "${APP_PID:-}" ] && "$TOOL" stop "$APP_PID" > /dev/null 2>&1
  [ "$CONFIG_EXISTED" -eq 1 ] && mv -f "$CONFIG_BACKUP" "$CONFIG" 2>/dev/null
  # iAm 现在不切输入法，这只是兜底：万一输入法被切走了，结束时切回去
  [ -n "${INPUT_AT_START:-}" ] && [ "$("$TOOL" input-source)" != "$INPUT_AT_START" ] && "$TOOL" input-source "$INPUT_AT_START" > /dev/null
  return 0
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

# 读一次面板的状态：PANEL_ON、FRONT_MINE、FRONT_NAME、INPUT、OTHER、ALIVE，以及面板的位置和尺寸（逻辑像素）
state() {
  state_text=$("$TOOL" info "$APP_PID")
  PANEL_ON=$(printf '%s\n' "$state_text" | grep -c "面板：在屏幕上")
  FRONT_MINE=$(printf '%s\n' "$state_text" | grep -c "（就是面板应用）")
  FRONT_NAME=$(printf '%s\n' "$state_text" | sed -n 's/^前台应用：\(.*\)$/\1/p')
  INPUT=$(printf '%s\n' "$state_text" | sed -n 's/^当前输入法：\(.*\)$/\1/p')
  OTHER=$(printf '%s\n' "$state_text" | sed -n 's/^其他窗口：\([0-9]*\).*/\1/p')
  # 面板在主显示器左边的话坐标是负数，所以符号也匹配上
  geometry=$(printf '%s\n' "$state_text" | sed -n 's/^面板：在屏幕上 (\(-\{0,1\}[0-9]*\),\(-\{0,1\}[0-9]*\)) \([0-9]*\)x\([0-9]*\).*/\1 \2 \3 \4/p')
  set -- $geometry
  PANEL_X=${1:-0} PANEL_Y=${2:-0} PANEL_W=${3:-0} PANEL_H=${4:-0}
  # 应用进程还在不在。不在了就是崩溃了：面板没了不能算“收起了”
  # （不用 kill -0：Git Bash 里的进程号和 Windows 的对不上）
  "$TOOL" alive "$APP_PID" && ALIVE=1 || ALIVE=0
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
  # 面板显示着的时候，应用名下不该有别的窗口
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

# 让工具来启动，由它报出进程号（见文件开头的说明）
APP_PID=$("$TOOL" launch "$APP" "$LOG")
# `pnpm tauri dev` 和构建写的是同一个文件。拿到的是开发模式的二进制的话，前端要从 Vite 加载，每一项都会失败
sleep 1
if grep -q "开发模式" "$LOG" 2>/dev/null; then
  echo "src-tauri/target/debug/iam.exe 是开发模式的二进制（跑过 pnpm tauri dev 之后就是这样），冒烟测试用不了它。先运行：
  pnpm exec tauri build --debug --no-bundle"
  exit 1
fi
wait_for "$LOG" "ready：皮肤"
echo "启动：$(grep "ready：皮肤" "$LOG" | sed 's/^.*ready：/ready：/')"

"$TOOL" info "$APP_PID"
state
check "$PANEL_ON" "刚启动时面板不在屏幕上"
echo "     现在的输入法：${INPUT}（后四位是语言：0409 英语，0804 中文）"

# 棋盘格窗口要先于面板显示：它一出现就会抢走前台，面板跟着失焦收起。它是普通窗口，面板置顶，所以面板会盖在它上面。
# 它盖住整块屏幕、只在底部留一条不留（整块都盖住的话系统会把它当成全屏窗口）。坐标是物理像素
set -- $("$TOOL" screen)
"$TOOL" launch "$BACKDROP" "$BACKDROP_LOG" 0 0 "$1" $(($2 - 120)) > /dev/null
sleep 1.5

# ---- 1. 快捷键唤出 ----
echo
echo "== 1. 快捷键唤出 =="
FRONT_BEFORE=$FRONT_NAME
INPUT_BEFORE=$INPUT
ensure_shown
check "$(panel_shown)" "按快捷键之后面板在屏幕上，并且是前台应用（之前的前台应用：${FRONT_BEFORE}）"
grep -E "show：|shown：" "$LOG" | sed 's/^\[ui\] t=+ *\([0-9.]*\)ms unix=[0-9]* /\1ms  /'
echo "     $(printf '%s\n' "$state_text" | sed -n 's/^面板：在屏幕上 //p')"
if [ "$INPUT" = "$INPUT_BEFORE" ]; then
  echo "     唤出前后输入法没变：${INPUT}（Windows 上 iAm 现在不切输入法，这一项只记录、不判定）"
else
  echo "     注意：唤出前后输入法变了：${INPUT_BEFORE} -> ${INPUT}（iAm 在 Windows 上没有切输入法的代码，是系统或 WebView2 自己切的）"
fi
DEFAULT_CENTER=$((PANEL_X + PANEL_W / 2))
"$TOOL" shot "$APP_PID" "$OUT/win-smoke-default.png" > /dev/null && echo "截图：$OUT/win-smoke-default.png"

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
"$TOOL" shot "$APP_PID" "$OUT/win-smoke-split.png" > /dev/null && echo "截图：$OUT/win-smoke-split.png"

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
if [ "$INPUT" = "$INPUT_BEFORE" ]; then
  echo "     收起前后输入法没变：${INPUT}"
else
  echo "     注意：收起前后输入法变了：${INPUT_BEFORE} -> ${INPUT}"
fi

# ---- 7. 唤出时有没有闪 ----
echo
echo "== 7. 唤出时有没有闪 =="
ensure_shown
"$TOOL" flash "$APP_PID"
check $? "唤出的过程中没有出现几乎纯色的一帧（5 个周期）"

echo
if [ "$FAILURES" -eq 0 ]; then echo "全部通过"; else echo "有 $FAILURES 项没通过"; fi
exit "$FAILURES"
