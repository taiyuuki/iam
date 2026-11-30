//! 面板窗口的显示和隐藏。
//!
//! 窗口只在启动时创建一次，之后一直藏着复用：内容早就渲染好了，
//! 唤出时只是把它摆到光标所在的显示器上，再显示出来。怎么摆由当前皮肤的摆放方式决定（见 Placement）。
//!
//! 收起不一定是立刻的。皮肤的离场动画有时间预算时，先通知前端放动画，放完了它再来调 finish_hide；
//! 它迟迟不来，就强制收起（见 request_hide）。

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewWindow};

use super::{log_line, unix_ms};

#[cfg(target_os = "macos")]
use super::input_source;

const LABEL: &str = "main";
/// 皮肤没说的时候，面板的上边缘放在显示器高度的百分之几处
const DEFAULT_TOP_RATIO: i32 = 22;
/// 摆在光标旁边时，面板离光标多远（逻辑像素）
const CURSOR_OFFSET: f64 = 24.0;
/// 前端迟迟不调 finish_hide 时，预算过后再等这么久就强制收起
const LEAVE_SLACK_MS: u64 = 100;
/// 离场预算的上限。前端加载皮肤时已经校验过，这里只是不让一个写坏的值把面板长时间留在屏幕上
const MAX_LEAVE_MS: u64 = 1000;

/// 面板摆在显示器的什么位置。皮肤在清单里写（window.placement、window.topRatio），前端加载皮肤时交过来
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Placement {
    /// 上部：上边缘在显示器高度的 topRatio 处
    Top,
    /// 正中
    Center,
    /// 光标的右下方
    Cursor,
}

#[derive(Clone, Copy)]
pub struct PlacementRule {
    pub placement: Placement,
    /// placement 是 Top 时，面板的上边缘放在显示器高度的百分之几处
    pub top_ratio: i32,
}

impl Default for PlacementRule {
    fn default() -> Self {
        Self {
            placement: Placement::Top,
            top_ratio: DEFAULT_TOP_RATIO,
        }
    }
}

/// 面板的状态。放在 Rust 这边，因为窗口是 Rust 管的：前端只跟着这里发的事件走
#[derive(Default)]
pub struct PanelState {
    /// 当前皮肤的摆放方式
    placement: PlacementRule,
    /// 当前皮肤的离场动画有多长时间（毫秒）
    leave_ms: u64,
    /// 正在离场：已经通知前端放动画，等它调 finish_hide。这期间点击一律穿透
    pub leaving: bool,
}

fn panel(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(LABEL)
}

fn shown(app: &AppHandle) -> bool {
    panel(app).is_some_and(|window| window.is_visible().unwrap_or(false))
}

fn update<T>(app: &AppHandle, change: impl FnOnce(&mut PanelState) -> T) -> Option<T> {
    let held = app.state::<Mutex<PanelState>>();
    let mut state = held.lock().ok()?;
    Some(change(&mut state))
}

fn leaving(app: &AppHandle) -> bool {
    update(app, |state| state.leaving).unwrap_or(false)
}

/// 前端加载了一套皮肤，把它的摆放方式交过来。之后每次唤出都按它来
#[tauri::command]
pub fn set_panel_placement(app: AppHandle, placement: Placement, top_ratio: f64) {
    let rule = PlacementRule {
        placement,
        top_ratio: top_ratio.round() as i32,
    };
    update(&app, |state| state.placement = rule);
}

/// 前端加载了一套皮肤，把它的离场动画的时间预算交过来。之后每次收起都先给前端留出这段时间
#[tauri::command]
pub fn set_panel_transitions(app: AppHandle, leave: f64) {
    let leave = leave.round().clamp(0.0, MAX_LEAVE_MS as f64) as u64;
    update(&app, |state| state.leave_ms = leave);
}

/// 一个收起的请求该怎么处理
#[derive(Debug, PartialEq, Eq)]
enum Hide {
    /// 没有预算：现在就收
    Now,
    /// 开始离场：通知前端放动画，最多等这么久
    Leave(u64),
    /// 面板没显示着，或者已经在离场了
    Ignore,
}

fn plan(visible: bool, state: &mut PanelState) -> Hide {
    if !visible || state.leaving {
        Hide::Ignore
    } else if state.leave_ms == 0 {
        Hide::Now
    } else {
        state.leaving = true;
        Hide::Leave(state.leave_ms)
    }
}

/// 按下快捷键：面板显示着就藏起来，藏着就显示出来
pub fn toggle(app: &AppHandle) {
    if leaving(app) {
        // 离场动画放到一半又按了快捷键：不收了，重新唤出。皮肤的过渡会从停下的地方倒回去
        update(app, |state| state.leaving = false);
        show(app);
    } else if shown(app) {
        request_hide(app, "快捷键");
    } else {
        show(app);
    }
}

pub fn show(app: &AppHandle) {
    let Some(window) = panel(app) else {
        return;
    };
    let started = Instant::now();
    let pressed_at = unix_ms();

    if let Err(error) = place(&window) {
        log_line(&format!("摆放面板失败：{error}"));
    }
    let placed = started.elapsed();

    // 上一次隐藏时把整个应用藏了起来（为了让出前台），先放出来
    #[cfg(target_os = "macos")]
    unhide_app();

    // 趁搜索框还没有拿到焦点，先把输入法切到英文键盘。
    // 输入框聚焦之后再切的话，系统会在光标旁边冒出一个“A”的提示，压在皮肤上
    #[cfg(target_os = "macos")]
    if !input_source::disabled() {
        input_source::use_english();
    }

    if let Err(error) = window.show() {
        log_line(&format!("显示面板失败：{error}"));
    }
    let shown = started.elapsed();

    // tao 在 macOS 上的 set_focus 会顺带把应用激活，这样面板才能接到键盘输入
    if let Err(error) = window.set_focus() {
        log_line(&format!("聚焦面板失败：{error}"));
    }
    let focused = started.elapsed();

    // 系统可以设置成“每个应用记住自己的输入法”。那种设置下，面板成了前台应用之后输入法可能又变回去了，所以再核对一次
    #[cfg(target_os = "macos")]
    if !input_source::disabled() && !input_source::is_keyboard_layout() {
        input_source::use_english();
    }

    let _ = window.emit("launcher-show", serde_json::json!({ "at": pressed_at }));
    log_line(&format!(
        "show：摆放 {placed:?}，显示 {shown:?}，聚焦 {focused:?}"
    ));
}

/// 要收起面板。不管从哪里发起（快捷键、失焦、前端执行完一个动作）都走这里
pub fn request_hide(app: &AppHandle, why: &str) {
    match update(app, |state| plan(shown(app), state)) {
        Some(Hide::Leave(leave)) => start_leave(app, why, leave),
        Some(Hide::Now) => hide(app, why),
        _ => {}
    }
}

/// 通知前端放离场动画，等它调 finish_hide。它迟迟不来（卡住了）就强制收起，面板不能一直留在屏幕上
fn start_leave(app: &AppHandle, why: &str, leave: u64) {
    if let Some(window) = panel(app) {
        let _ = window.emit("launcher-leave", ());
    }
    log_line(&format!("leave：{why}，等前端放离场动画，预算 {leave} 毫秒"));

    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(leave + LEAVE_SLACK_MS));
        // 回到主线程再看一遍：这期间前端多半已经收起面板了
        let late = app.clone();
        if let Err(error) = app.run_on_main_thread(move || {
            if leaving(&late) {
                log_line("leave：前端一直没有收起面板，强制收起");
                hide(&late, "离场超时");
            }
        }) {
            log_line(&format!("强制收起面板失败：{error}"));
        }
    });
}

/// 现在就收起面板。没有预算的收起、前端放完了离场动画（finish_hide）、强制收起，走的都是这里
pub fn hide(app: &AppHandle, why: &str) {
    // 不管刚才是不是在离场，现在都不在了。晚到的“强制收起”看到这一点就什么都不做
    update(app, |state| state.leaving = false);
    let Some(window) = panel(app) else {
        return;
    };
    if !window.is_visible().unwrap_or(false) {
        return;
    }
    let _ = window.emit("launcher-hide", ());
    if let Err(error) = window.hide() {
        log_line(&format!("隐藏面板失败：{error}"));
    }

    // 把应用也藏起来，系统就会把前台交还给之前用的那个应用
    #[cfg(target_os = "macos")]
    if let Err(error) = app.hide() {
        log_line(&format!("隐藏应用失败：{error}"));
    }

    // 应用让出前台之后才把输入法切回去：这时前台已经是用户原来用的那个应用，切回去的正是它原来的输入法
    #[cfg(target_os = "macos")]
    if !input_source::disabled() {
        input_source::restore();
    }

    log_line(&format!("hide：{why}"));
}

/// 失焦不一定是真的离开了面板：先显示、再把焦点给它的中间也会失焦一次。所以过一会儿再看。
///
/// 正在开发皮肤的时候（pnpm skin dev）不收起：改文件要切到编辑器里去，面板收起了就看不出改动
pub fn focus_lost(app: &AppHandle) {
    if super::skins::dev_skin().is_some() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(150));
        let Some(window) = panel(&app) else {
            return;
        };
        let visible = window.is_visible().unwrap_or(false);
        let focused = window.is_focused().unwrap_or(true);
        if visible && !focused {
            // 回到主线程再收起：离场动画放完之后要把输入法切回去，系统的输入法接口只能在主线程上用
            let handle = app.clone();
            if let Err(error) = app.run_on_main_thread(move || request_hide(&handle, "失焦")) {
                log_line(&format!("收起面板失败：{error}"));
            }
        }
    });
}

/// 把面板摆到光标所在的显示器上，怎么摆按当前皮肤的摆放方式来
pub fn place(window: &WebviewWindow) -> tauri::Result<()> {
    let cursor = window.app_handle().cursor_position()?;
    let rule = update(window.app_handle(), |state| state.placement).unwrap_or_default();
    let monitor = window
        .available_monitors()?
        .into_iter()
        .find(|monitor| {
            let origin = monitor.position();
            let size = monitor.size();
            let right = f64::from(origin.x + size.width as i32);
            let bottom = f64::from(origin.y + size.height as i32);
            cursor.x >= f64::from(origin.x)
                && cursor.x < right
                && cursor.y >= f64::from(origin.y)
                && cursor.y < bottom
        })
        .or_else(|| window.current_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return Ok(());
    };

    // 窗口的逻辑尺寸不变，但换到缩放比例不同的显示器上之后，物理尺寸会跟着变
    let scale = monitor.scale_factor();
    let size = window.outer_size()?;
    let own = window.scale_factor()?;
    let width = (f64::from(size.width) / own * scale).round() as i32;
    let height = (f64::from(size.height) / own * scale).round() as i32;

    let origin = monitor.position();
    let area = monitor.size();
    let left = origin.x;
    let top = origin.y;
    let right = origin.x + area.width as i32;
    let bottom = origin.y + area.height as i32;
    // 水平居中。面板比显示器还宽的话贴着左边
    let center_x = left + (right - left - width).max(0) / 2;
    let (x, y) = match rule.placement {
        // 上边缘在 topRatio 处；面板太高的话收回来，下边不超过显示器的底边
        Placement::Top => (
            center_x,
            (top + (bottom - top) * rule.top_ratio / 100)
                .min(bottom - height)
                .max(top),
        ),
        Placement::Center => (center_x, top + (bottom - top - height).max(0) / 2),
        // 光标的右下方。放不下就往回收，整个面板留在这块显示器里
        Placement::Cursor => {
            let offset = (CURSOR_OFFSET * scale).round() as i32;
            let x = (cursor.x.round() as i32 + offset)
                .min(right - width)
                .max(left);
            let y = (cursor.y.round() as i32 + offset)
                .min(bottom - height)
                .max(top);
            (x, y)
        }
    };
    window.set_position(PhysicalPosition::new(x, y))
}

#[cfg(target_os = "macos")]
fn unhide_app() {
    use objc2_app_kit::NSApplication;
    use objc2_foundation::MainThreadMarker;

    // 快捷键的回调在主线程上。不在主线程就不能碰 AppKit
    let Some(main_thread) = MainThreadMarker::new() else {
        log_line("取消隐藏应用失败：不在主线程上");
        return;
    };
    NSApplication::sharedApplication(main_thread).unhide(None);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 收起的流程跟着离场预算变。面板显示没显示由调用方交进来，所以这里不用开窗口
    #[test]
    fn 收起的请求按预算分流() {
        // 没有预算的皮肤：现在就收
        let mut state = PanelState::default();
        assert_eq!(plan(true, &mut state), Hide::Now);
        assert!(!state.leaving);

        // 有预算：开始离场
        state.leave_ms = 160;
        assert_eq!(plan(true, &mut state), Hide::Leave(160));
        assert!(state.leaving);
        // 离场还没完又来一个收起的请求（比如这时失焦了）：不理，等前端的 finish_hide
        assert_eq!(plan(true, &mut state), Hide::Ignore);
        assert_eq!(plan(false, &mut state), Hide::Ignore);

        // 收完之后可以再来
        state.leaving = false;
        assert_eq!(plan(true, &mut state), Hide::Leave(160));
        // 面板没显示着：什么都不做，也不会被改成离场
        state.leaving = false;
        assert_eq!(plan(false, &mut state), Hide::Ignore);
        assert!(!state.leaving);
    }
}
