//! 配置：一个 JSON 文件，放在系统的应用配置目录里。
//!   skin           当前用的皮肤
//!   hotkey         唤出面板的全局快捷键，例如 Alt+Space
//!   skinSettings   每套皮肤的设置项各是多少：皮肤名 -> (设置项 -> 值)。皮肤加载时读；现在只能手改这个文件
//!   skinDirs       额外的外部皮肤目录，除了配置目录下的 skins/ 之外再从这些目录里找皮肤。支持 ~

use std::{collections::BTreeMap, fs, path::PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// 一个设置项的值：颜色是字符串，范围是数字
pub type SettingValue = serde_json::Value;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    #[serde(default = "default_skin")]
    pub skin: String,
    /// 不写就是 Alt+Space。没设置的时候不往配置文件里写这一项
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hotkey: Option<String>,
    /// 没改过的设置项不往配置文件里写
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "lenient"
    )]
    pub skin_settings: BTreeMap<String, BTreeMap<String, SettingValue>>,
    /// 没写就不往配置文件里写这一项
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skin_dirs: Option<Vec<String>>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            skin: default_skin(),
            hotkey: None,
            skin_settings: BTreeMap::new(),
            skin_dirs: None,
        }
    }
}

fn default_skin() -> String {
    "default".to_string()
}

/// skinSettings 是用户手写的。写坏了（类型不对）就当没写，不要连累别的配置项：
/// 整个文件解析失败的话，连皮肤和快捷键都会退回默认值
fn lenient<'de, D>(
    deserializer: D,
) -> Result<BTreeMap<String, BTreeMap<String, SettingValue>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).unwrap_or_default())
}

pub fn path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?;
    Ok(dir.join("config.json"))
}

/// 读配置。文件不存在、或者内容不是合法的 JSON，就当它是空的。
/// 设了 IAM_SKIN_DEV（pnpm skin dev）时皮肤固定是正在开发的那一套，不看配置文件
pub fn load(app: &AppHandle) -> Config {
    let mut config: Config = fs::read_to_string(path(app).unwrap_or_default())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    if let Some(name) = super::skins::dev_skin() {
        config.skin = name;
    }
    config
}

#[tauri::command]
pub fn get_config(app: AppHandle) -> Config {
    load(&app)
}

/// 改当前用的皮肤。正在开发皮肤的时候（pnpm skin dev）不动配置文件：那时的皮肤是 IAM_SKIN_DEV 说了算
#[tauri::command]
pub fn set_skin(app: AppHandle, name: String) -> Result<(), String> {
    if super::skins::dev_skin().is_some() {
        return Ok(());
    }
    update(&app, |config| config.skin = name)
}

/// 改一套皮肤的某个设置项
#[tauri::command]
pub fn set_skin_setting(
    app: AppHandle,
    skin: String,
    key: String,
    value: SettingValue,
) -> Result<(), String> {
    update(&app, |config| {
        config
            .skin_settings
            .entry(skin)
            .or_default()
            .insert(key, value);
    })
}

fn write(app: &AppHandle, config: &Config) -> Result<(), String> {
    let path = path(app)?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    }
    let text = serde_json::to_string_pretty(config).map_err(|error| error.to_string())?;
    fs::write(path, text + "\n").map_err(|error| error.to_string())
}

/// 改一项配置：读出来、改、写回去。没动到的项（比如用户手写的快捷键）原样留着
fn update(app: &AppHandle, change: impl FnOnce(&mut Config)) -> Result<(), String> {
    let mut config = load(app);
    change(&mut config);
    write(app, &config)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn 没写的项补上默认值() {
        let config: Config = serde_json::from_str("{}").unwrap();
        assert_eq!(config.skin, "default");
        assert_eq!(config.hotkey, None);
        assert!(config.skin_settings.is_empty());
    }

    #[test]
    fn 设置项按皮肤名分组() {
        // 颜色值里的 "# 正好是 r#"…"# 的结束符，所以这里要多一个井号
        let config: Config = serde_json::from_str(
            r##"{"skin":"split","skinSettings":{"split":{"opacity":0.5,"accent":"#fff"}}}"##,
        )
        .unwrap();
        assert_eq!(config.skin, "split");
        assert_eq!(config.skin_settings["split"]["opacity"], json!(0.5));
        assert_eq!(config.skin_settings["split"]["accent"], json!("#fff"));
    }

    #[test]
    fn 设置项写坏了不影响别的配置() {
        let config: Config =
            serde_json::from_str(r#"{"skin":"split","hotkey":"Ctrl+Alt+K","skinSettings":"oops"}"#)
                .unwrap();
        assert_eq!(config.skin, "split");
        assert_eq!(config.hotkey.as_deref(), Some("Ctrl+Alt+K"));
        assert!(config.skin_settings.is_empty());
    }

    #[test]
    fn 写出来的文件里字段名是驼峰的() {
        let text = serde_json::to_string(&Config::default()).unwrap();
        assert_eq!(text, r#"{"skin":"default"}"#);
    }

    #[test]
    fn 皮肤目录不写就没有_写了原样留着() {
        let config: Config = serde_json::from_str("{}").unwrap();
        assert_eq!(config.skin_dirs, None);

        let config: Config =
            serde_json::from_str(r#"{"skinDirs":["~/dotfiles/iam/skins","D:\\skins"]}"#).unwrap();
        assert_eq!(
            config.skin_dirs,
            Some(vec![
                "~/dotfiles/iam/skins".to_string(),
                "D:\\skins".to_string()
            ])
        );
        let text = serde_json::to_string(&config).unwrap();
        assert!(
            text.contains(r#""skinDirs":["~/dotfiles/iam/skins","D:\\skins"]"#),
            "{text}"
        );
    }
}
