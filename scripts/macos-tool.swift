// macOS 上的冒烟测试工具：模拟快捷键和打字、查看面板窗口的状态、合成点击、截屏、连续截帧看有没有闪。
// 截屏和合成点击会用到辅助功能、屏幕录制权限。
//
//   macos-tool info   <pid>                     前台应用、面板窗口、焦点窗口、当前输入法
//   macos-tool hotkey                           按一次 Option+空格
//   macos-tool key    <return|escape|down|up|delete>
//   macos-tool type   <文字>
//   macos-tool click  <x> <y>                   全局坐标，光标停稳 300 毫秒后点一下
//   macos-tool shot   <pid> <输出.png>          截面板矩形范围。面板后面必须是棋盘格窗口，否则不截
//   macos-tool flash  <pid>                     面板显示着时调用：先收起，再按快捷键唤出，期间连续截帧
//   macos-tool input-source [<名字>]            打印当前输入法；给了名字就切过去
//   macos-tool permissions                      合成按键要的辅助功能权限、截屏要的屏幕录制权限，给了没有
//
// 用 swiftc -target arm64-apple-macos13.0 编译，见 scripts/macos-smoke.sh。

import AppKit
import ApplicationServices
import Carbon
import CoreGraphics
import Foundation

func fail(_ message: String) -> Never {
  FileHandle.standardError.write("error: \(message)\n".data(using: .utf8)!)
  exit(2)
}

/// 暂停若干毫秒。系统的 sleep 按秒算，名字也容易搞混，所以自己起一个
func pauseMs(_ ms: useconds_t) { usleep(ms * 1000) }

// ---- 窗口 ----

struct Win {
  let id: CGWindowID
  let pid: pid_t
  let name: String
  let owner: String
  let layer: Int
  let bounds: CGRect
}

func onScreenWindows() -> [Win] {
  let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
  guard let list = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else { return [] }
  return list.compactMap { info in
    guard let id = info[kCGWindowNumber as String] as? CGWindowID,
          let pid = info[kCGWindowOwnerPID as String] as? pid_t,
          let dict = info[kCGWindowBounds as String] as? NSDictionary,
          let bounds = CGRect(dictionaryRepresentation: dict as CFDictionary)
    else { return nil }
    return Win(
      id: id, pid: pid, name: info[kCGWindowName as String] as? String ?? "",
      owner: info[kCGWindowOwnerName as String] as? String ?? "",
      layer: info[kCGWindowLayer as String] as? Int ?? 0, bounds: bounds)
  }
}

/// 面板窗口在屏幕上时的样子；藏着的时候是 nil。
/// 要按标题找：输入法切换时系统会在应用名下建一个提示用的小窗口，不能把它当成面板
func panel(_ pid: pid_t) -> Win? {
  onScreenWindows().first { $0.pid == pid && $0.name == "iAm" }
}

func frontmost() -> NSRunningApplication? { NSWorkspace.shared.frontmostApplication }

func inputSourceId(_ source: TISInputSource) -> String {
  guard let pointer = TISGetInputSourceProperty(source, kTISPropertyInputSourceID) else { return "?" }
  return Unmanaged<NSString>.fromOpaque(pointer).takeUnretainedValue() as String
}

func currentInputSourceId() -> String {
  guard let source = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue() else { return "?" }
  return inputSourceId(source)
}

/// 切到指定名字的输入法。测试结束时用它把输入法恢复原样：万一应用中途崩了，也不会把输入法留在别的地方
func selectInputSource(id: String) {
  guard let list = TISCreateInputSourceList(nil, false)?.takeRetainedValue() as? [TISInputSource] else {
    fail("拿不到输入法列表")
  }
  guard let source = list.first(where: { inputSourceId($0) == id }) else { fail("找不到输入法 \(id)") }
  guard TISSelectInputSource(source) == noErr else { fail("切到输入法 \(id) 失败") }
  print("输入法现在是 \(currentInputSourceId())")
}

// ---- 键盘 / 鼠标 ----

let keyCodes: [String: CGKeyCode] = ["space": 49, "return": 36, "escape": 53, "down": 125, "up": 126, "option": 58, "delete": 51]

func postKey(_ name: String, down: Bool, flags: CGEventFlags = []) {
  guard let code = keyCodes[name], let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else {
    fail("不认识的键：\(name)")
  }
  event.flags = flags
  event.post(tap: .cghidEventTap)
}

func hotkey() {
  postKey("option", down: true)
  pauseMs(20)
  postKey("space", down: true, flags: .maskAlternate)
  pauseMs(20)
  postKey("space", down: false, flags: .maskAlternate)
  postKey("option", down: false)
}

func typeText(_ text: String) {
  for scalar in text.unicodeScalars {
    var characters = [UniChar(scalar.value)]
    for down in [true, false] {
      guard let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down) else { continue }
      event.keyboardSetUnicodeString(stringLength: 1, unicodeString: &characters)
      event.post(tap: .cghidEventTap)
    }
    pauseMs(15)
  }
}

func cursorOrigin() -> CGPoint { CGEvent(source: nil)?.location ?? .zero }

func click(x: Double, y: Double) {
  let target = CGPoint(x: x, y: y)
  let origin = cursorOrigin()
  CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: target, mouseButton: .left)?.post(tap: .cghidEventTap)
  pauseMs(300)
  CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: target, mouseButton: .left)?.post(tap: .cghidEventTap)
  pauseMs(40)
  CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: target, mouseButton: .left)?.post(tap: .cghidEventTap)
  pauseMs(250)
  CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: origin, mouseButton: .left)?.post(tap: .cghidEventTap)
}

// ---- 截屏 ----

/// 面板矩形范围内，从前往后必须先遇到面板、再遇到棋盘格窗口，才截。这样截图里只有这两个窗口
func guardedPanelRect(_ pid: pid_t) -> CGRect {
  guard let window = panel(pid) else { fail("面板不在屏幕上") }
  let inner = window.bounds.insetBy(dx: 2, dy: 2)
  let overlapping = onScreenWindows().filter { $0.layer <= window.layer && $0.bounds.intersects(inner) }
  guard overlapping.count >= 2, overlapping[0].id == window.id, overlapping[1].name == "backdrop" else {
    fail("面板矩形范围内不只是面板和棋盘格窗口，不截图。从前往后：\(overlapping.prefix(4).map { "\($0.owner)「\($0.name)」" })")
  }
  return window.bounds
}

func run(_ launch: String, _ arguments: [String]) throws {
  let process = Process()
  process.executableURL = URL(fileURLWithPath: launch)
  process.arguments = arguments
  try process.run()
  process.waitUntilExit()
  guard process.terminationStatus == 0 else { fail("\(launch) 退出码 \(process.terminationStatus)") }
}

func shot(pid: pid_t, output: String) throws {
  let rect = guardedPanelRect(pid)
  let region = "\(Int(rect.minX)),\(Int(rect.minY)),\(Int(rect.width)),\(Int(rect.height))"
  try run("/usr/sbin/screencapture", ["-x", "-R", region, output])
  print("已截 \(region) 到 \(output)")
}

/// 一帧的概况：面板窗口这时在不在屏幕上，矩形里最常见的那种颜色占多大比例
struct Frame {
  let at: TimeInterval
  let onScreen: Bool
  let uniform: Double
}

func captureFrame(_ rect: CGRect, onScreen: Bool) -> Frame? {
  guard let image = CGWindowListCreateImage(rect, .optionOnScreenOnly, kCGNullWindowID, [.bestResolution]) else { return nil }
  let width = image.width, height = image.height
  guard width > 0, height > 0 else { return nil }
  var bytes = [UInt8](repeating: 0, count: width * height * 4)
  guard let context = CGContext(
    data: &bytes, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
    space: CGColorSpaceCreateDeviceRGB(),
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)
  else { return nil }
  context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))

  var histogram: [UInt32: Int] = [:]
  for i in stride(from: 3, to: bytes.count, by: 4) where bytes[i] > 250 {
    let quantized = (UInt32(bytes[i - 3]) >> 3) << 10 | (UInt32(bytes[i - 2]) >> 3) << 5 | UInt32(bytes[i - 1]) >> 3
    histogram[quantized, default: 0] += 1
  }
  return Frame(at: Date().timeIntervalSince1970, onScreen: onScreen, uniform: Double(histogram.values.max() ?? 0) / Double(width * height))
}

/// 几乎只有一种颜色的帧
func plainFrames(_ frames: [Frame]) -> [Frame] {
  frames.filter { $0.uniform > 0.95 }
}

/// 面板收起再唤出的过程中连续截帧，看有没有闪。连测几个周期。
///
/// 只截面板正中心的一小块：截得快，一帧只要几毫秒，面板从出现到画好 内容的那一两帧也来得及截到。
/// 这块的边长比棋盘格的一格（40 像素）大，所以面板藏着的时候这块里一定有黑有白；
/// 哪一帧几乎只剩一种颜色（全白、全黑），就是闪了。
func flash(pid: pid_t) {
  let rect = guardedPanelRect(pid)
  let probe = CGRect(x: rect.midX - 32, y: rect.midY - 32, width: 64, height: 64)
  print("面板矩形 \(rect)，每帧只截中间 64x64 的一块")

  var frames: [Frame] = []
  var presses: [TimeInterval] = []
  for _ in 1...5 {
    hotkey()  // 面板显示着，按快捷键会收起
    pauseMs(500)
    guard panel(pid) == nil else { fail("按了快捷键之后面板还在屏幕上") }

    // 从按键前 60 毫秒截到按键后 260 毫秒
    let begin = Date().timeIntervalSince1970
    var pressed: TimeInterval?
    while Date().timeIntervalSince1970 - begin < 0.32 {
      if pressed == nil, Date().timeIntervalSince1970 - begin > 0.06 {
        pressed = Date().timeIntervalSince1970
        hotkey()
      }
      if let frame = captureFrame(probe, onScreen: panel(pid) != nil) { frames.append(frame) }
    }
    presses.append(pressed ?? begin)
  }

  var latencies: [Int] = []
  var plain = 0
  var plainBefore = 0
  for pressed in presses {
    // 只看这一个周期里的帧
    let cycle = frames.filter { $0.at >= pressed - 0.05 && $0.at <= pressed + 0.3 }
    if let appeared = cycle.first(where: { $0.onScreen }) {
      latencies.append(Int((appeared.at - pressed) * 1000))
      // 面板出现之后（包括出现的那一帧）不应该有几乎只剩一种颜色的帧
      plain += plainFrames(cycle.filter { $0.at >= appeared.at }).count
    }
    // 按键之前那里是黑白棋盘格，本来就不该是纯色。这一项是为了确认这个测法本身有效
    plainBefore += plainFrames(cycle.filter { $0.at < pressed }).count
  }
  let shown = frames.filter(\.onScreen).count
  print("5 个周期一共截了 \(frames.count) 帧，平均每帧 \(Int(1600.0 / Double(frames.count))) 毫秒；其中面板在屏幕上的有 \(shown) 帧")
  print("面板出现之后（包括出现的那一帧）几乎只剩一种颜色的帧：\(plain) 帧")
  print("按键之前（那里应当是黑白棋盘格）几乎只剩一种颜色的帧：\(plainBefore) 帧（应当是 0，不是 0 说明这个测法本身不准）")
  print(latencies.isEmpty ? "没捕捉到面板出现的画面" : "从按下快捷键到面板第一次出现在屏幕上：\(latencies.min()!)–\(latencies.max()!) 毫秒（各周期：\(latencies)），精度受截帧间隔限制")
  exit(plain == 0 && plainBefore == 0 && latencies.count == presses.count ? 0 : 1)
}

// ---- permissions ----

/// 合成按键和点击要辅助功能权限，截屏要屏幕录制权限。没给的话事件被悄悄丢掉，测出来的每一项都是失败，还不说为什么。
/// 所以测试一开始先查一遍。权限是跟着“启动这个工具的应用”走的（从终端里跑就是那个终端应用）
func permissions() {
  let accessibility = AXIsProcessTrusted()
  let screenRecording = CGPreflightScreenCaptureAccess()
  print("辅助功能：\(accessibility ? "有" : "没有")")
  print("屏幕录制：\(screenRecording ? "有" : "没有")")
  exit(accessibility && screenRecording ? 0 : 1)
}

// ---- info ----

func info(pid: pid_t) {
  let front = frontmost()
  let mine = front?.processIdentifier == pid
  print("前台应用：\(front?.localizedName ?? "?")\(mine ? "（就是面板应用）" : "")")

  if let window = panel(pid) {
    print("面板：在屏幕上 (\(Int(window.bounds.minX)),\(Int(window.bounds.minY))) \(Int(window.bounds.width))x\(Int(window.bounds.height)) layer=\(window.layer)")
  } else {
    print("面板：不在屏幕上")
  }
  // 除了面板，这个应用名下还有没有别的窗口在屏幕上（比如输入法切换时系统弹的提示）
  let others = onScreenWindows().filter { $0.pid == pid && $0.name != "iAm" }
  print("其他窗口：\(others.count)\(others.isEmpty ? "" : " " + others.map { "\($0.bounds)" }.joined(separator: " "))")

  let application = AXUIElementCreateApplication(pid)
  var value: CFTypeRef?
  let error = AXUIElementCopyAttributeValue(application, kAXFocusedWindowAttribute as CFString, &value)
  if error == .success, let window = value {
    var title: CFTypeRef?
    AXUIElementCopyAttributeValue(unsafeBitCast(window, to: AXUIElement.self), kAXTitleAttribute as CFString, &title)
    print("焦点窗口：\(title as? String ?? "（没有标题）")")
  } else {
    print("焦点窗口：没有（应用不在前台，或者没有窗口）")
  }
  print("当前输入法：\(currentInputSourceId())")
}

// ---- 入口 ----

let usage = """
用法：
  macos-tool info   <pid>
  macos-tool hotkey
  macos-tool key    <return|escape|down|up|delete>
  macos-tool type   <文字>
  macos-tool click  <x> <y>
  macos-tool shot   <pid> <输出.png>
  macos-tool flash  <pid>
  macos-tool input-source [<名字>]
  macos-tool permissions
"""

let arguments = CommandLine.arguments
let command = arguments.count > 1 ? arguments[1] : ""
switch command {
case "info" where arguments.count == 3:
  info(pid: pid_t(arguments[2])!)
case "hotkey" where arguments.count == 2:
  hotkey()
case "key" where arguments.count == 3:
  postKey(arguments[2], down: true)
  pauseMs(20)
  postKey(arguments[2], down: false)
case "type" where arguments.count == 3:
  typeText(arguments[2])
case "click" where arguments.count == 4:
  click(x: Double(arguments[2])!, y: Double(arguments[3])!)
case "shot" where arguments.count == 4:
  try shot(pid: pid_t(arguments[2])!, output: arguments[3])
case "flash" where arguments.count == 3:
  flash(pid: pid_t(arguments[2])!)
case "input-source" where arguments.count == 2:
  print(currentInputSourceId())
case "input-source" where arguments.count == 3:
  selectInputSource(id: arguments[2])
case "permissions" where arguments.count == 2:
  permissions()
default:
  print(usage)
  exit(64)
}
