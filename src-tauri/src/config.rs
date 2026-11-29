//! 配置：一个 JSON 文件，放在系统的应用配置目录里。
//!   skin    当前用的皮肤
//!   hotkey  唤出面板的全局快捷键，例如 Alt+Space

use std::{fs, path::PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

#[derive(Clone, Serialize, Deserialize)]
pub struct Config {
    #[serde(default = "default_skin")]
    pub skin: String,
    /// 不写就是 Alt+Space。没设置的时候不往配置文件里写这一项
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hotkey: Option<String>,
}

fn default_skin() -> String {
    "default".to_string()
}

pub fn path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|error| error.to_string())?;
    Ok(dir.join("config.json"))
}

/// 读配置。文件不存在、或者内容不是合法的 JSON，就当它是空的
pub fn load(app: &AppHandle) -> Config {
    fs::read_to_string(path(app).unwrap_or_default())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or(Config { skin: default_skin(), hotkey: None })
}

#[tauri::command]
pub fn get_config(app: AppHandle) -> Config {
    load(&app)
}

/// 改当前用的皮肤。快捷键是用户手写在配置文件里的，原样留着
#[tauri::command]
pub fn set_config(app: AppHandle, skin: String) -> Result<(), String> {
    let path = path(&app)?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    }
    let text = serde_json::to_string_pretty(&Config { skin, ..load(&app) }).map_err(|error| error.to_string())?;
    fs::write(path, text + "\n").map_err(|error| error.to_string())
}
