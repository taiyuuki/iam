//! 面板窗口的显示和隐藏。
//!
//! 窗口只在启动时创建一次，之后一直藏着复用：内容早就渲染好了，
//! 唤出时只是把它摆到光标所在的显示器上，再显示出来。

use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewWindow};

use super::{log_line, unix_ms};

#[cfg(target_os = "macos")]
use super::input_source;

const LABEL: &str = "main";
/// 面板的上边缘放在显示器高度的百分之几处
const TOP_RATIO: i32 = 22;

fn panel(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(LABEL)
}

/// 按下快捷键：面板显示着就藏起来，藏着就显示出来
pub fn toggle(app: &AppHandle) {
    match panel(app) {
        Some(window) if window.is_visible().unwrap_or(false) => hide(app, "快捷键"),
        _ => show(app),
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
    log_line(&format!("show：摆放 {placed:?}，显示 {shown:?}，聚焦 {focused:?}"));
}

pub fn hide(app: &AppHandle, why: &str) {
    let Some(window) = panel(app) else {
        return;
    };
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

/// 失焦不一定是真的离开了面板：先显示、再把焦点给它的中间也会失焦一次。所以过一会儿再看
pub fn focus_lost(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(150));
        let Some(window) = panel(&app) else {
            return;
        };
        let visible = window.is_visible().unwrap_or(false);
        let focused = window.is_focused().unwrap_or(true);
        if visible && !focused {
            // 回到主线程再收起：收起的时候要把输入法切回去，系统的输入法接口只能在主线程上用
            let handle = app.clone();
            if let Err(error) = app.run_on_main_thread(move || hide(&handle, "失焦")) {
                log_line(&format!("收起面板失败：{error}"));
            }
        }
    });
}

/// 把面板摆到光标所在的显示器上：水平居中，上边缘在显示器上部
pub fn place(window: &WebviewWindow) -> tauri::Result<()> {
    let cursor = window.app_handle().cursor_position()?;
    let monitor = window
        .available_monitors()?
        .into_iter()
        .find(|monitor| {
            let origin = monitor.position();
            let size = monitor.size();
            let right = f64::from(origin.x + size.width as i32);
            let bottom = f64::from(origin.y + size.height as i32);
            cursor.x >= f64::from(origin.x) && cursor.x < right && cursor.y >= f64::from(origin.y) && cursor.y < bottom
        })
        .or_else(|| window.current_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return Ok(());
    };

    // 窗口的逻辑宽度不变，但换到缩放比例不同的显示器上之后，物理宽度会跟着变
    let scale = monitor.scale_factor();
    let size = window.outer_size()?;
    let width = (f64::from(size.width) / window.scale_factor()? * scale).round() as i32;

    let origin = monitor.position();
    let area = monitor.size();
    let x = origin.x + (area.width as i32 - width) / 2;
    let y = origin.y + (area.height as i32 * TOP_RATIO) / 100;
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
