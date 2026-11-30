//! 点击穿透：光标在轮廓之外时让面板窗口忽略鼠标事件，点击落到后面的窗口上。
//!
//! Tauri 没有内置这个功能。“哪些像素算面板”由前端按皮肤的布局算成一张掩码交过来（src/engine/hitMask.ts）。
//! 窗口一旦开始忽略鼠标事件，网页就收不到鼠标移动了，所以光标位置只能由原生侧自己拿；
//! 命中判断和切换也都在这条轮询线程上直接做，不经过前后端往返，
//! 尽量缩短“光标已经出了轮廓、窗口还没开始忽略鼠标”的时间窗。

use std::sync::Mutex;
use std::time::Duration;

use tauri::{AppHandle, Manager, State};

use super::{log_line, panel::PanelState};

/// 命中掩码：窗口里每个逻辑像素是不是“实体”。1 表示点击由面板接收，0 表示穿透
struct HitMask {
    width: u32,
    height: u32,
    solid: Vec<u8>,
}

#[derive(Default)]
pub struct HitState {
    mask: Option<HitMask>,
    version: u64,
}

/// 前端交来新的掩码。runs 是游程编码：从 0 开始，依次是“非实体的长度、实体的长度、非实体的长度……”
#[tauri::command]
pub fn set_hit_mask(
    state: State<'_, Mutex<HitState>>,
    width: u32,
    height: u32,
    runs: Vec<u32>,
) -> Result<(), String> {
    let mut solid = Vec::with_capacity((width as usize) * (height as usize));
    let mut value = 0u8;
    for run in &runs {
        solid.extend(std::iter::repeat_n(value, *run as usize));
        value ^= 1;
    }
    if solid.len() != (width as usize) * (height as usize) {
        return Err(format!(
            "掩码长度 {} 与 {}x{} 不符",
            solid.len(),
            width,
            height
        ));
    }

    let mut state = state.lock().unwrap();
    state.mask = Some(HitMask {
        width,
        height,
        solid,
    });
    state.version += 1;
    Ok(())
}

pub fn spawn_watcher(app: AppHandle) {
    std::thread::spawn(move || {
        let state = app.state::<Mutex<HitState>>();
        let panel_state = app.state::<Mutex<PanelState>>();
        let mut last = None;
        let mut ignoring = false;

        loop {
            std::thread::sleep(Duration::from_millis(4));

            let Some(panel) = app.get_webview_window("main") else {
                continue;
            };
            if !panel.is_visible().unwrap_or(false) {
                last = None;
                continue;
            }

            let (Ok(cursor), Ok(origin), Ok(scale)) = (
                app.cursor_position(),
                panel.outer_position(),
                panel.scale_factor(),
            ) else {
                continue;
            };
            // 相对面板窗口左上角的逻辑像素，和前端的坐标是同一套
            let x = (cursor.x - f64::from(origin.x)) / scale;
            let y = (cursor.y - f64::from(origin.y)) / scale;

            // 离场动画期间一律穿透：面板已经在走了，别再吃掉点击
            let leaving = match panel_state.lock() {
                Ok(state) => state.leaving,
                Err(_) => true,
            };

            let (version, solid) = {
                let state = state.lock().unwrap();
                let solid = match &state.mask {
                    Some(mask) => {
                        x >= 0.0
                            && y >= 0.0
                            && x < f64::from(mask.width)
                            && y < f64::from(mask.height)
                            && mask.solid[(y as u32 * mask.width + x as u32) as usize] != 0
                    }
                    None => false,
                };
                (state.version, solid)
            };
            // 光标没动、掩码也没换、离场也没开始或结束，就不用重新判断
            if last == Some((x, y, version, leaving)) {
                continue;
            }
            last = Some((x, y, version, leaving));

            let should_ignore = leaving || !solid;
            if should_ignore != ignoring {
                ignoring = should_ignore;
                if let Err(error) = panel.set_ignore_cursor_events(ignoring) {
                    log_line(&format!("set_ignore_cursor_events 失败：{error}"));
                }
                log_line(&format!("ignore-cursor-events -> {ignoring}"));
            }
        }
    });
}
