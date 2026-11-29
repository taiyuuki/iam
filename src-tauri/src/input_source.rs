//! 输入法（只在 macOS 上）：面板显示时切到英文键盘，收起时切回原来的输入法。
//!
//! 面板里打的是命令、网址、算式。如果留着中文输入法，敲进去的字母会先进输入法的组词框，搜索框里什么都收不到。
//!
//! 用的是系统的 TIS 接口，有两条规矩，违反任何一条系统都会直接把进程杀掉：
//!   - 只能在主线程上调用
//!   - 列表（TISCreateInputSourceList）里的输入法归列表管，列表释放了它们也就没了。
//!     所以这里对外只给 Selected：它自己持有一份引用，不依赖列表还在不在

use std::ffi::c_void;
use std::sync::Mutex;

use core_foundation::array::{CFArray, CFArrayRef};
use core_foundation::base::{CFType, CFTypeRef, TCFType};
use core_foundation::dictionary::CFDictionaryRef;
use core_foundation::string::{CFString, CFStringRef};

type TISInputSourceRef = *mut c_void;

/// 普通键盘布局在“类型”属性里的取值；输入法（拼音、五笔）是别的值
const KEYBOARD_LAYOUT: &str = "TISTypeKeyboardLayout";

unsafe extern "C" {
    static kTISPropertyInputSourceID: CFStringRef;
    static kTISPropertyInputSourceType: CFStringRef;

    fn TISCopyCurrentKeyboardInputSource() -> TISInputSourceRef;
    fn TISCreateInputSourceList(
        properties: CFDictionaryRef,
        include_all_installed: u8,
    ) -> CFArrayRef;
    fn TISGetInputSourceProperty(source: TISInputSourceRef, property: CFStringRef) -> CFTypeRef;
    fn TISSelectInputSource(source: TISInputSourceRef) -> i32;
    fn CFRetain(value: CFTypeRef) -> CFTypeRef;
}

/// 面板显示之前的输入法，收起的时候切回它
static PREVIOUS: Mutex<Option<String>> = Mutex::new(None);

/// 一个输入法。自己持有一份引用
struct Selected(CFType);

impl Selected {
    fn id(&self) -> Option<String> {
        text_property(self.reference(), id_key())
    }

    fn is_keyboard_layout(&self) -> bool {
        text_property(self.reference(), type_key()).as_deref() == Some(KEYBOARD_LAYOUT)
    }

    fn select(&self) -> Result<(), i32> {
        let status = unsafe { TISSelectInputSource(self.reference()) };
        if status == 0 { Ok(()) } else { Err(status) }
    }

    fn reference(&self) -> TISInputSourceRef {
        self.0.as_CFTypeRef() as TISInputSourceRef
    }
}

/// 当前正在用的输入法。TISCopyCurrentKeyboardInputSource 返回的引用归调用者
fn current() -> Selected {
    Selected(unsafe {
        CFType::wrap_under_create_rule(TISCopyCurrentKeyboardInputSource() as CFTypeRef)
    })
}

/// 一组输入法
struct InputSources(CFArray<CFType>);

impl InputSources {
    /// 所有已经启用的输入法。没启用的切不过去，所以不要那些
    fn enabled() -> Self {
        Self(unsafe {
            CFArray::wrap_under_create_rule(TISCreateInputSourceList(std::ptr::null(), 0))
        })
    }

    /// 按名字找一个。找到之后它就不再依赖这个列表
    fn get(&self, id: &str) -> Option<Selected> {
        self.sources()
            .find(|source| source.id().as_deref() == Some(id))
    }

    /// 第一个普通的键盘布局（ABC、美式英语这些）
    fn first_keyboard_layout(&self) -> Option<Selected> {
        self.sources().find(|source| source.is_keyboard_layout())
    }

    fn sources(&self) -> impl Iterator<Item = Selected> + '_ {
        self.0
            .iter()
            .map(|item| retained(item.as_CFTypeRef() as TISInputSourceRef))
    }
}

fn id_key() -> CFStringRef {
    unsafe { kTISPropertyInputSourceID }
}

fn type_key() -> CFStringRef {
    unsafe { kTISPropertyInputSourceType }
}

/// 给列表里的一项（或者别的借来的输入法）再加一份引用
fn retained(reference: TISInputSourceRef) -> Selected {
    Selected(unsafe { CFType::wrap_under_create_rule(CFRetain(reference as CFTypeRef)) })
}

/// 取一个字符串属性。属性的值归输入法自己管，这里只是借来看一眼
fn text_property(source: TISInputSourceRef, property: CFStringRef) -> Option<String> {
    let value = unsafe { TISGetInputSourceProperty(source, property) };
    if value.is_null() {
        return None;
    }
    let text = unsafe { CFString::wrap_under_get_rule(value as CFStringRef) };
    Some(text.to_string())
}

/// 设了环境变量 IAM_KEEP_INPUT_SOURCE 就不自动切换输入法
pub fn disabled() -> bool {
    std::env::var_os("IAM_KEEP_INPUT_SOURCE").is_some()
}

/// 系统的输入法接口只能在主线程上用
fn on_main_thread() -> bool {
    objc2_foundation::MainThreadMarker::new().is_some()
}

/// 现在是不是普通键盘布局
pub fn is_keyboard_layout() -> bool {
    on_main_thread() && current().is_keyboard_layout()
}

/// 切到英文键盘。原来就是普通键盘布局的话什么都不做
pub fn use_english() {
    if !on_main_thread() {
        super::log_line("输入法：不在主线程上，没有切到英文键盘");
        return;
    }

    let now = current();
    let Some(current) = now.id() else {
        return;
    };
    if now.is_keyboard_layout() {
        return;
    }

    // 优先用 ABC，其次美式英语，再不行就随便一个已经启用的键盘布局
    let sources = InputSources::enabled();
    let english = ["com.apple.keylayout.ABC", "com.apple.keylayout.US"]
        .iter()
        .find_map(|id| sources.get(id))
        .or_else(|| sources.first_keyboard_layout());
    let Some(english) = english else {
        super::log_line(&format!(
            "输入法：当前是 {current}，但系统里没有启用任何英文键盘，面板里没法打英文"
        ));
        return;
    };

    match english.select() {
        Ok(()) => {
            let name = english.id().unwrap_or_default();
            super::log_line(&format!("输入法：{current} -> {name}"));
            // 只记第一次切走时的那个输入法：之后万一要再切一次，当前已经是英文键盘了
            let mut previous = PREVIOUS.lock().unwrap();
            if previous.is_none() {
                *previous = Some(current);
            }
        }
        Err(status) => super::log_line(&format!("输入法：切到英文键盘失败，错误码 {status}")),
    }
}

/// 切回面板显示之前的输入法
pub fn restore() {
    if !on_main_thread() {
        // 不把之前记下的输入法丢掉，下次还有机会切回去
        super::log_line("输入法：不在主线程上，这次没有切回去");
        return;
    }

    let Some(previous) = PREVIOUS.lock().unwrap().take() else {
        return;
    };
    let Some(source) = InputSources::enabled().get(&previous) else {
        super::log_line(&format!("输入法：找不到原来的 {previous}，没法切回去"));
        return;
    };
    match source.select() {
        Ok(()) => super::log_line(&format!("输入法：切回 {previous}")),
        Err(status) => super::log_line(&format!("输入法：切回 {previous} 失败，错误码 {status}")),
    }
}
