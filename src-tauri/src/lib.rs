//! iAm 的原生侧。前端负责皮肤和搜索，这里负责和系统打交道：
//!   - 全局快捷键唤出 / 隐藏面板，并把它摆到光标所在的显示器上
//!   - 面板失焦时收起。皮肤的离场动画有时间预算时，等前端放完动画再收
//!   - 点击穿透：光标在轮廓之外时让窗口忽略鼠标事件
//!   - 打开链接、写剪贴板、读写配置

mod click_through;
mod config;
#[cfg(target_os = "macos")]
mod input_source;
mod panel;
mod skins;

use std::sync::{LazyLock, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use tauri::Manager;
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tauri_plugin_opener::OpenerExt;

static START: LazyLock<Instant> = LazyLock::new(Instant::now);

/// 前端把状态打过来。所有日志都进标准输出，带两个时间：启动以来的毫秒数、Unix 时间毫秒数
#[tauri::command]
fn log(message: String) {
    log_line(&message);
}

fn log_line(message: &str) {
    let unix_ms = unix_ms();
    println!(
        "[ui] t=+{:>8.1}ms unix={unix_ms} {message}",
        START.elapsed().as_secs_f64() * 1000.0
    );
}

fn unix_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

struct Hotkey(String);

#[tauri::command]
fn get_hotkey(hotkey: tauri::State<'_, Hotkey>) -> String {
    hotkey.0.clone()
}

/// 正在开发的皮肤（pnpm skin dev）：有就返回它的名字。前端据此决定要不要把皮肤的警告显示在面板上
#[tauri::command]
fn skin_dev() -> Option<String> {
    skins::dev_skin()
}

/// 前端量出内容的高度之后，让窗口跟上
#[tauri::command]
fn set_panel_size(window: tauri::WebviewWindow, width: f64, height: f64) -> tauri::Result<()> {
    window.set_size(tauri::LogicalSize::new(width, height))
}

/// 面板显示着的时候换了摆放方式或者宽度不同的皮肤：把它重新摆一次（还是光标所在的显示器）
#[tauri::command]
fn center_panel(window: tauri::WebviewWindow) {
    if let Err(error) = panel::place(&window) {
        log_line(&format!("重新摆放面板失败：{error}"));
    }
}

/// 前端要收起面板（按了 Esc、执行完一个动作）。皮肤的离场动画有时间预算的话，面板要等动画放完才真的收起
#[tauri::command]
fn hide_panel(app: tauri::AppHandle) {
    panel::request_hide(&app, "前端请求");
}

/// 前端放完了离场动画，现在收起
#[tauri::command]
fn finish_hide(app: tauri::AppHandle) {
    panel::hide(&app, "离场动画放完");
}

#[tauri::command]
fn open_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("只打开 http 和 https 链接".into());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn copy_text(app: tauri::AppHandle, text: String) -> Result<(), String> {
    app.clipboard()
        .write_text(text)
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn quit(app: tauri::AppHandle) {
    log_line("quit");
    app.exit(0);
}

/// 配置文件和环境变量里都没写快捷键时用它
const DEFAULT_HOTKEY: &str = "Alt+Space";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        panel::toggle(app);
                    }
                })
                .build(),
        )
        .manage(Mutex::new(click_through::HitState::default()))
        .manage(Mutex::new(panel::PanelState::default()))
        .invoke_handler(tauri::generate_handler![
            log,
            get_hotkey,
            config::get_config,
            config::set_skin,
            config::set_skin_setting,
            skins::list_external_skins,
            skins::read_external_skin,
            skins::read_external_skin_manifest,
            skin_dev,
            set_panel_size,
            panel::set_panel_placement,
            panel::set_panel_transitions,
            center_panel,
            hide_panel,
            finish_hide,
            open_url,
            copy_text,
            quit,
            click_through::set_hit_mask,
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Focused(false) = event {
                panel::focus_lost(window.app_handle());
            }
        })
        .setup(|app| {
            // 启动器不在程序坞、任务切换器里占位置
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let config = config::load(app.handle());
            // 快捷键：配置文件优先，其次环境变量，最后才是默认值
            let hotkey_text = config
                .hotkey
                .or_else(|| std::env::var("IAM_HOTKEY").ok())
                .unwrap_or_else(|| DEFAULT_HOTKEY.to_string());
            app.manage(Hotkey(hotkey_text.clone()));

            let hotkey: Shortcut = match hotkey_text.parse() {
                Ok(hotkey) => hotkey,
                Err(error) => {
                    return startup_failed(app, &format!(
                        "快捷键 {hotkey_text:?} 写得不对，要写成 Alt+Space 这样：{error:?}"
                    ));
                }
            };
            // 一个快捷键只能被一个程序注册。被别的程序占了就明确说出来，不要带着一个按不出来的快捷键继续跑
            if let Err(error) = app.global_shortcut().register(hotkey) {
                return startup_failed(app, &format!(
                    "注册快捷键 {hotkey_text} 失败：{error}。多半是已经被别的程序占用了，可以在配置文件里换一个"
                ));
            }
            click_through::spawn_watcher(app.handle().clone());

            if tauri::is_dev() {
                // `pnpm tauri dev` 编出来的是这种版本：前端从 Vite 开发服务器加载，没有服务器时面板里什么都没有。
                // 它和 `pnpm exec tauri build` 写的是同一个文件，冒烟测试靠这一行认出它
                log_line("开发模式：前端从 Vite 开发服务器加载。冒烟测试要用 pnpm exec tauri build --debug --no-bundle 编出来的版本");
            }
            // 正在开发皮肤（pnpm skin dev <名字>）：盯着皮肤目录，文件一改就让前端重新加载；打开 devtools
            if let Some(name) = skins::dev_skin() {
                match skins::watch(app.handle(), &name) {
                    Ok(()) => log_line(&format!("皮肤开发：盯着皮肤 {name}，文件一改就重新加载；面板不随失焦收起")),
                    Err(error) => log_line(&format!("皮肤开发：{error}，热重载用不了")),
                }
                // 脚本里用的时候（比如自动验证）不想弹出 devtools 的窗口，设 IAM_NO_DEVTOOLS
                if std::env::var_os("IAM_NO_DEVTOOLS").is_none()
                    && let Some(window) = app.get_webview_window("main") {
                        window.open_devtools();
                    }
            }
            log_line(&format!(
                "ready：快捷键 {hotkey_text}，配置文件 {}",
                config::path(app.handle()).unwrap_or_default().display()
            ));
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// 启动失败：把原因打出来，再退出
fn startup_failed(app: &tauri::App, reason: &str) -> Result<(), Box<dyn std::error::Error>> {
    log_line(&format!(
        "启动失败：{reason}。配置文件在 {}",
        config::path(app.handle()).unwrap_or_default().display()
    ));
    app.handle().exit(1);
    Ok(())
}
