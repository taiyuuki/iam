//! 外部皮肤：放在程序之外的目录里，不用重新构建程序就能加皮肤。
//!
//! 皮肤目录有两个来源：配置目录下的 skins/，再加上配置文件 skinDirs 里列的目录。
//! 每个子目录是一套皮肤，目录名就是皮肤的名字，里面必须有 skin.json。
//!
//! 这里只管“列出来”和“读进来”：读进来的文件内容是 base64。清单合不合法、模板对不对，都由前端判断。

use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

use base64::Engine;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use super::{config, log_line};

/// 一套皮肤最多读这么多文件、这么多个字节。配置里指错目录的时候，不至于把很大的东西整个读进内存
const MAX_FILES: usize = 200;
const MAX_BYTES: u64 = 20 * 1024 * 1024;
/// 最多往下找这么多层目录
const MAX_DEPTH: usize = 8;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SkinInfo {
    pub name: String,
    pub dir: String,
}

#[derive(Clone, Serialize)]
pub struct SkinFile {
    /// 相对皮肤目录的路径，目录之间用 / 分开
    pub path: String,
    /// 文件内容，base64
    pub data: String,
}

#[derive(Clone, Serialize)]
pub struct SkinFiles {
    pub name: String,
    pub dir: String,
    pub files: Vec<SkinFile>,
}

/// 所有的皮肤目录：配置目录下的 skins/，加上配置文件 skinDirs 里列的（~ 展开成用户的主目录）
pub fn dirs(app: &AppHandle) -> Vec<PathBuf> {
    let home = app.path().home_dir().ok();
    let expand = |path: &str| match (path.strip_prefix('~'), &home) {
        (Some(rest), Some(home)) if rest.is_empty() || rest.starts_with('/') => {
            home.join(rest.trim_start_matches('/'))
        }
        _ => PathBuf::from(path),
    };
    let mut all = vec![
        app.path()
            .app_config_dir()
            .map(|dir| dir.join("skins"))
            .unwrap_or_default(),
    ];
    all.extend(
        config::load(app)
            .skin_dirs
            .iter()
            .flatten()
            .map(String::as_str)
            .map(expand),
    );
    all
}

/// 能当皮肤名的字符：字母、数字、连字符、下划线、点。没有路径分隔符，所以拿名字拼路径不会走出皮肤目录
fn is_valid_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

/// 一个目录下的皮肤：每个带着 skin.json 的子目录，按名字排好
fn list_in(root: &Path) -> Vec<SkinInfo> {
    let mut found: Vec<SkinInfo> = fs::read_dir(root)
        .map(|entries| {
            entries
                .flatten()
                .filter_map(|entry| {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    if !is_valid_name(&name) || !entry.path().join("skin.json").is_file() {
                        return None;
                    }
                    Some(SkinInfo {
                        name,
                        dir: entry.path().to_string_lossy().into_owned(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    found.sort_by(|a, b| a.name.cmp(&b.name));
    found
}

/// 把一套皮肤目录下的文件全部读进来。跳过隐藏的文件和目录
fn read_in(dir: &Path) -> Result<Vec<SkinFile>, String> {
    let mut files = Vec::new();
    collect(dir, dir, &mut files, &mut 0, 0)?;
    Ok(files)
}

fn collect(
    root: &Path,
    dir: &Path,
    files: &mut Vec<SkinFile>,
    total: &mut u64,
    depth: usize,
) -> Result<(), String> {
    if depth > MAX_DEPTH {
        return Ok(());
    }
    let entries =
        fs::read_dir(dir).map_err(|error| format!("读不了目录 {}：{error}", dir.display()))?;
    for entry in entries {
        let entry = entry.map_err(|error| error.to_string())?;
        if entry.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        let path = entry.path();
        if path.is_dir() {
            collect(root, &path, files, total, depth + 1)?;
        } else if path.is_file() {
            if files.len() >= MAX_FILES {
                return Err(format!(
                    "皮肤 {} 里的文件超过 {MAX_FILES} 个",
                    root.display()
                ));
            }
            let data = fs::read(&path)
                .map_err(|error| format!("读不了文件 {}：{error}", path.display()))?;
            *total += data.len() as u64;
            if *total > MAX_BYTES {
                return Err(format!(
                    "皮肤 {} 加起来超过 {} MB",
                    root.display(),
                    MAX_BYTES / 1024 / 1024
                ));
            }
            let path = relative(root, &path);
            files.push(SkinFile {
                path,
                data: base64::engine::general_purpose::STANDARD.encode(data),
            });
        }
    }
    Ok(())
}

/// 文件相对皮肤目录的路径，目录之间用 / 分开（Windows 上不然会是反斜杠）
fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

/// 名字对应的外部皮肤目录。几个目录里有重名的，排在前面的那个算
fn find(app: &AppHandle, name: &str) -> Option<PathBuf> {
    if !is_valid_name(name) {
        return None;
    }
    dirs(app)
        .into_iter()
        .map(|root| root.join(name))
        .find(|dir| dir.join("skin.json").is_file())
}

/// 所有的外部皮肤。几个目录里有重名的，排在前面的那个算
pub fn list(app: &AppHandle) -> Vec<SkinInfo> {
    let mut all: Vec<SkinInfo> = Vec::new();
    for skin in dirs(app).into_iter().flat_map(|root| list_in(&root)) {
        if !all.iter().any(|known| known.name == skin.name) {
            all.push(skin);
        }
    }
    all
}

pub fn read(app: &AppHandle, name: &str) -> Result<SkinFiles, String> {
    let dir = find(app, name).ok_or_else(|| format!("外部皮肤里没有 {name}"))?;
    let files = read_in(&dir)?;
    Ok(SkinFiles {
        name: name.to_string(),
        dir: dir.to_string_lossy().into_owned(),
        files,
    })
}

/// 只读清单。列出所有皮肤的时候用，不用把每套皮肤的图片都读进来
pub fn read_manifest(app: &AppHandle, name: &str) -> Result<String, String> {
    let dir = find(app, name).ok_or_else(|| format!("外部皮肤里没有 {name}"))?;
    fs::read_to_string(dir.join("skin.json"))
        .map_err(|error| format!("读不了 {}：{error}", dir.join("skin.json").display()))
}

#[tauri::command]
pub fn list_external_skins(app: AppHandle) -> Vec<SkinInfo> {
    list(&app)
}

#[tauri::command]
pub fn read_external_skin(app: AppHandle, name: String) -> Result<SkinFiles, String> {
    read(&app, &name)
}

#[tauri::command]
pub fn read_external_skin_manifest(app: AppHandle, name: String) -> Result<String, String> {
    read_manifest(&app, &name)
}

// ---- 开发皮肤 ----

/// 设了 IAM_SKIN_DEV（pnpm skin dev <名字>）时它的值：正在开发的那套皮肤
pub fn dev_skin() -> Option<String> {
    std::env::var("IAM_SKIN_DEV")
        .ok()
        .filter(|name| !name.trim().is_empty())
}

/// 开发皮肤时盯着它的目录：文件一改就发一个 skin-changed 事件，内容是皮肤名，前端收到后重新加载。
///
/// 保存一次文件常常连着来好几个事件（改内容、改时间戳……），所以等 150 毫秒里没有新事件了再发。
/// 这套皮肤要是挂不上，前端会记一笔、留着原来那套，等下次改对了再换上。
pub fn watch(app: &AppHandle, name: &str) -> Result<(), String> {
    use notify::Watcher;

    let dir = find(app, name).ok_or_else(|| format!("外部皮肤里没有 {name}"))?;
    let (sender, receiver) = std::sync::mpsc::channel::<()>();
    let mut watcher =
        notify::recommended_watcher(move |event: Result<notify::Event, notify::Error>| {
            // 读文件（Access）不算，别的都算
            if let Ok(event) = event
                && matches!(
                    event.kind,
                    notify::EventKind::Create(_)
                        | notify::EventKind::Modify(_)
                        | notify::EventKind::Remove(_)
                ) {
                    let _ = sender.send(());
                }
        })
        .map_err(|error| format!("监听不了皮肤目录 {}：{error}", dir.display()))?;
    watcher
        .watch(&dir, notify::RecursiveMode::Recursive)
        .map_err(|error| format!("监听不了皮肤目录 {}：{error}", dir.display()))?;

    let app = app.clone();
    let name = name.to_string();
    std::thread::spawn(move || {
        // watcher 得一直活着：它一丢，监听就停了
        let _watcher = watcher;
        while receiver.recv().is_ok() {
            std::thread::sleep(Duration::from_millis(150));
            while receiver.try_recv().is_ok() {}
            log_line(&format!("皮肤 {name} 的文件变了"));
            let _ = app.emit("skin-changed", name.clone());
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 建一个临时的皮肤目录，里面放几套皮肤
    fn fixture(tag: &str, skins: &[(&str, &[(&str, &str)])]) -> PathBuf {
        let root = std::env::temp_dir().join(format!("iam-skins-{}-{}", std::process::id(), tag));
        for (name, files) in skins {
            for (path, content) in *files {
                let file = root.join(name).join(path);
                fs::create_dir_all(file.parent().unwrap()).unwrap();
                fs::write(file, content).unwrap();
            }
        }
        root
    }

    const MANIFEST: &str = r#"{"name":"x","engine":1,"window":{"width":400,"minHeight":100,"maxHeight":500},"surfaces":{"main":{"template":"main.html","style":"main.css"}}}"#;

    #[test]
    fn 带着清单的子目录才算皮肤() {
        let root = fixture(
            "list",
            &[
                ("zeta", &[("skin.json", MANIFEST)]),
                (
                    "alpha",
                    &[("skin.json", MANIFEST), ("main.html", "<div></div>")],
                ),
                ("没有清单", &[("main.html", "<div></div>")]),
                (".hidden", &[("skin.json", MANIFEST)]),
                ("not a skin", &[("skin.json", MANIFEST)]),
            ],
        );
        let names: Vec<String> = list_in(&root).into_iter().map(|skin| skin.name).collect();
        fs::remove_dir_all(&root).unwrap();
        // 按名字排序；没有 skin.json 的、名字里带空格的、以点开头的都不算
        assert_eq!(names, ["alpha", "zeta"]);
    }

    #[test]
    fn 目录不存在就当没有皮肤() {
        let root = std::env::temp_dir().join(format!("iam-skins-{}-missing", std::process::id()));
        assert!(list_in(&root).is_empty());
    }

    #[test]
    fn 把一套皮肤的文件都读进来() {
        let root = fixture(
            "read",
            &[(
                "demo",
                &[
                    ("skin.json", MANIFEST),
                    ("main.html", "<div></div>"),
                    ("assets/logo.svg", "<svg/>"),
                    (".DS_Store", "junk"),
                ],
            )],
        );
        let mut files = read_in(&root.join("demo")).unwrap();
        fs::remove_dir_all(&root).unwrap();
        files.sort_by(|a, b| a.path.cmp(&b.path));
        let paths: Vec<&str> = files.iter().map(|file| file.path.as_str()).collect();
        assert_eq!(paths, ["assets/logo.svg", "main.html", "skin.json"]);
        // 内容是 base64；目录之间用 / 分开；隐藏文件不读
        assert_eq!(
            files[0].data,
            base64::engine::general_purpose::STANDARD.encode("<svg/>")
        );
        assert_eq!(
            files[1].data,
            base64::engine::general_purpose::STANDARD.encode("<div></div>")
        );
    }

    #[test]
    fn 皮肤名里不能有路径() {
        assert!(is_valid_name("demo"));
        assert!(is_valid_name("my-skin_1.2"));
        assert!(!is_valid_name(""));
        assert!(!is_valid_name(".git"));
        assert!(!is_valid_name("../demo"));
        assert!(!is_valid_name("a/b"));
        assert!(!is_valid_name("a\\b"));
        assert!(!is_valid_name("有中文"));
    }
}
