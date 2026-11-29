// Windows 上的冒烟测试工具。子命令和 scripts/macos-tool.swift 一一对应：
// 模拟快捷键和打字、查看面板窗口的状态、合成点击、截屏、连续截帧看有没有闪。
//
// 启动和结束面板应用的两个子命令（launch、stop）来自 tauri-irregular-edge 的 probe.cs：
// Git Bash 的 $! 可能只是一个中间等待进程的号，和真正的应用对不上，kill 也结束不了它，所以由这里来启动并报出进程号。
//
//   windows-tool info         <pid>            前台应用、面板窗口、焦点窗口、当前输入法
//   windows-tool hotkey                        按一次 Alt+空格
//   windows-tool key          <return|escape|down|up|delete>
//   windows-tool type         <文字>
//   windows-tool click        <x> <y>          逻辑像素，光标停稳 300 毫秒后点一下
//   windows-tool shot         <pid> <输出.png> 截面板矩形范围（物理像素）。面板后面必须是棋盘格窗口，否则不截
//   windows-tool flash        <pid>            面板显示着时调用：先收起，再按快捷键唤出，期间连续截帧
//   windows-tool input-source [<编号>]         打印当前输入法；给了编号就切过去
//   windows-tool screen                        主显示器的宽和高（物理像素）
//   windows-tool alive        <pid>            进程还在不在：在返回 0，不在返回 1
//   windows-tool launch       <程序> <日志文件> [参数...]   启动程序，打印进程号
//   windows-tool stop         <pid>            关掉面板应用和棋盘格窗口
//
// 坐标：info 报的、click 收的，都是逻辑像素，按面板窗口所在显示器的缩放比例换算，和 macOS 版一样。
//
// 只用系统自带的 .NET Framework 编译（所以只能写 C# 5 的语法），不需要装 SDK。
// 老版 csc 不认路径里的正斜杠，-out 之类带冒号的选项要写在源文件名前面：
//   csc -nologo -codepage:65001 -r:System.Drawing.dll -out:tool.exe scripts/windows-tool.cs
// 不开 Windows 也能先检查能不能编译：scripts/win-check/check.sh

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// ---- Win32 ----
static class Native {
  public delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }

  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X, Y; }

  // INPUT 是一个联合体：4 字节的类型，之后是对齐过的 MOUSEINPUT / KEYBDINPUT（64 位下偏移 8，32 位下偏移 4）
  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT { public int Dx, Dy; public uint MouseData, DwFlags, Time; public IntPtr DwExtraInfo; }

  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT { public ushort WVk, WScan; public uint DwFlags, Time; public IntPtr DwExtraInfo; }

  [StructLayout(LayoutKind.Explicit)]
  public struct INPUTUNION {
    [FieldOffset(0)] public MOUSEINPUT Mi;
    [FieldOffset(0)] public KEYBDINPUT Ki;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT { public uint Type; public INPUTUNION U; }

  [StructLayout(LayoutKind.Sequential)]
  public struct GUITHREADINFO {
    public int cbSize;
    public uint Flags;
    public IntPtr HwndActive, HwndFocus, HwndCapture, HwndMenuOwner, HwndMoveSize, HwndCaret;
    public RECT RcCaret;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct STARTUPINFO {
    public int cb;
    public string lpReserved, lpDesktop, lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2;
    public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public uint dwProcessId, dwThreadId; }

  [StructLayout(LayoutKind.Sequential)]
  public struct SECURITY_ATTRIBUTES { public int nLength; public IntPtr lpSecurityDescriptor; public int bInheritHandle; }

  [DllImport("user32.dll")]
  public static extern bool SetProcessDpiAwarenessContext(IntPtr context);

  [DllImport("user32.dll")]
  public static extern int GetSystemMetrics(int index);

  [DllImport("user32.dll")]
  public static extern uint GetDpiForWindow(IntPtr hwnd);

  [DllImport("user32.dll")]
  public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hwnd);

  [DllImport("user32.dll")]
  public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetClassName(IntPtr hwnd, StringBuilder text, int max);

  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);

  [DllImport("user32.dll", EntryPoint = "GetWindowLongW")]
  public static extern int GetWindowLong(IntPtr hwnd, int index);

  [DllImport("user32.dll")]
  public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);

  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll")]
  public static extern bool SetWindowPos(IntPtr hwnd, IntPtr insertAfter, int x, int y, int cx, int cy, uint flags);

  [DllImport("user32.dll")]
  public static extern IntPtr WindowFromPoint(POINT point);

  [DllImport("user32.dll")]
  public static extern bool GetCursorPos(out POINT point);

  [DllImport("user32.dll")]
  public static extern bool SetCursorPos(int x, int y);

  [DllImport("user32.dll")]
  public static extern uint SendInput(uint count, INPUT[] inputs, int size);

  [DllImport("user32.dll")]
  public static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO info);

  [DllImport("user32.dll")]
  public static extern IntPtr GetKeyboardLayout(uint thread);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern IntPtr LoadKeyboardLayout(string number, uint flags);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);

  // 启动信息按指针传（STARTUPINFOEX 的布局是 STARTUPINFO 后面跟一个属性列表指针），C# 的结构体表达不了
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "CreateProcessW")]
  public static extern bool CreateProcessExtended(string applicationName, StringBuilder commandLine, IntPtr processAttributes,
    IntPtr threadAttributes, bool inheritHandles, uint creationFlags, IntPtr environment, string currentDirectory,
    IntPtr startupInfo, out PROCESS_INFORMATION processInformation);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref int size);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size,
    IntPtr previousValue, IntPtr returnSize);

  [DllImport("kernel32.dll")]
  public static extern void DeleteProcThreadAttributeList(IntPtr list);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern IntPtr CreateFile(string name, uint desiredAccess, uint shareMode, ref SECURITY_ATTRIBUTES securityAttributes,
    uint creationDisposition, uint flagsAndAttributes, IntPtr templateFile);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool CloseHandle(IntPtr handle);

  [DllImport("user32.dll")]
  public static extern IntPtr GetDC(IntPtr hwnd);

  [DllImport("user32.dll")]
  public static extern int ReleaseDC(IntPtr hwnd, IntPtr hdc);

  [DllImport("gdi32.dll")]
  public static extern bool BitBlt(IntPtr hdc, int x, int y, int width, int height, IntPtr source, int sourceX, int sourceY, uint rop);

  [DllImport("dwmapi.dll")]
  public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);
}

class ToolError : Exception {
  public ToolError(string message) : base(message) {}
}

sealed class WinInfo {
  public IntPtr Hwnd;
  public uint Pid;
  public string Title = "";
  public string Cls = "";
  public int ExStyle;
  public Native.RECT Rect;

  public WinInfo(IntPtr hwnd) {
    Hwnd = hwnd;
    Native.GetWindowThreadProcessId(hwnd, out Pid);
    Native.GetWindowRect(hwnd, out Rect);
    ExStyle = Native.GetWindowLong(hwnd, -20); // GWL_EXSTYLE
    StringBuilder text = new StringBuilder(256);
    Native.GetWindowText(hwnd, text, text.Capacity);
    Title = text.ToString();
    Native.GetClassName(hwnd, text, text.Capacity);
    Cls = text.ToString();
  }

  public int Width { get { return Rect.Right - Rect.Left; } }
  public int Height { get { return Rect.Bottom - Rect.Top; } }

  // 在面板范围内它会不会接到鼠标，由 Overlapping 填上
  public bool TakesMouse;

  public bool Contains(Native.RECT other) {
    return Rect.Left <= other.Left && Rect.Top <= other.Top && Rect.Right >= other.Right && Rect.Bottom >= other.Bottom;
  }

  public string Describe() {
    string position = string.Format(CultureInfo.InvariantCulture, "({0},{1}) {2}x{3} exstyle=0x{4:X8}", Rect.Left, Rect.Top,
      Width, Height, ExStyle);
    return "pid=" + Pid + " class=" + Cls + "「" + Title + "」" + position;
  }

  public string RectText() {
    return string.Format(CultureInfo.InvariantCulture, "({0},{1}) {2}x{3}", Rect.Left, Rect.Top, Width, Height);
  }
}

// 一张截图的像素。内存里是 BGRA 顺序，每行 Stride 个字节
sealed class Raster {
  public int Width;
  public int Height;
  public int Stride;
  public byte[] Data;

  public Raster(Bitmap bmp) {
    Width = bmp.Width;
    Height = bmp.Height;
    BitmapData d = bmp.LockBits(new Rectangle(0, 0, Width, Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
    try {
      Stride = d.Stride;
      Data = new byte[Stride * Height];
      Marshal.Copy(d.Scan0, Data, 0, Data.Length);
    } finally {
      bmp.UnlockBits(d);
    }
  }

  public int R(int x, int y) { return Data[y * Stride + x * 4 + 2]; }
  public int G(int x, int y) { return Data[y * Stride + x * 4 + 1]; }
  public int B(int x, int y) { return Data[y * Stride + x * 4]; }
}

static class Tool {
  const uint SRCCOPY = 0x00CC0020;
  const uint CAPTUREBLT = 0x40000000;
  const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  const uint MOUSEEVENTF_LEFTUP = 0x0004;
  const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
  const uint KEYEVENTF_KEYUP = 0x0002;
  const uint KEYEVENTF_UNICODE = 0x0004;
  const uint SWP_NOSIZE = 0x0001;
  const uint SWP_NOMOVE = 0x0002;
  const uint SWP_NOACTIVATE = 0x0010;
  const int DWMWA_CLOAKED = 14;
  const uint WM_INPUTLANGCHANGEREQUEST = 0x0050;
  const uint KLF_NOTELLSHELL = 0x0080;
  const string PanelTitle = "iAm"; // 和 src-tauri/tauri.conf.json 里窗口的 title 一致
  const string BackdropTitle = "backdrop"; // scripts/windows-backdrop.cs 里窗口的标题
  // tao（Tauri 的窗口库）在主线程上建的一个 22x22 的辅助窗口，贴在屏幕左上角：别的线程往事件循环里投递事件要经过它。
  // 它按定义是“可见”的（要可见才收得到 WM_PAINT），但带 LAYERED 和 TRANSPARENT 样式，不画东西、不接鼠标、不进任务栏
  const string TaoHelperClass = "Tao Thread Event Target";

  // ---- 输出 ----

  static double Now() {
    return (double)Stopwatch.GetTimestamp() / Stopwatch.Frequency;
  }

  static uint Pid(string text) {
    uint pid;
    if (!uint.TryParse(text, out pid)) throw new ToolError("进程号不对：" + text);
    return pid;
  }

  static double Number(string text) {
    return double.Parse(text, CultureInfo.InvariantCulture);
  }

  static string F(double value) {
    return value.ToString("0.####", CultureInfo.InvariantCulture);
  }

  /// 精确到亚毫秒的等待。Sleep(1) 实际会睡十几毫秒，测“到了之后几毫秒内点击”时太粗
  static void SleepPrecise(int ms) {
    if (ms <= 0) return;
    long target = Stopwatch.GetTimestamp() + (long)(ms * (Stopwatch.Frequency / 1000.0));
    while (true) {
      long remain = target - Stopwatch.GetTimestamp();
      if (remain <= 0) return;
      if (remain > Stopwatch.Frequency / 400) Thread.Sleep((int)(remain * 1000.0 / Stopwatch.Frequency) - 1);
      else Thread.SpinWait(50);
    }
  }

  // ---- 窗口 ----

  /// 屏幕上的顶层窗口，按 z-order 从前往后
  static List<WinInfo> OnScreenWindows() {
    List<WinInfo> list = new List<WinInfo>();
    Native.EnumWindows(delegate(IntPtr hwnd, IntPtr lParam) {
      if (!Native.IsWindowVisible(hwnd)) return true;
      int cloaked; // 被 DWM 藏起来的窗口（最小化的 UWP 应用之类）不算在屏幕上
      if (Native.DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, out cloaked, 4) == 0 && cloaked != 0) return true;
      WinInfo win = new WinInfo(hwnd);
      if (win.Width <= 0 || win.Height <= 0) return true;
      list.Add(win);
      return true;
    }, IntPtr.Zero);
    return list;
  }

  /// 面板窗口在屏幕上时的样子；藏着的时候是 null。要按标题找：应用名下可能还有别的窗口
  static WinInfo FindPanel(uint pid) {
    return OnScreenWindows().FirstOrDefault(delegate(WinInfo w) { return w.Pid == pid && w.Title == PanelTitle; });
  }

  static WinInfo FindBackdrop() {
    return OnScreenWindows().FirstOrDefault(delegate(WinInfo w) { return w.Title == BackdropTitle; });
  }

  /// 面板窗口的缩放比例：一个逻辑像素等于几个物理像素
  static double ScaleOf(WinInfo panel) {
    return Native.GetDpiForWindow(panel.Hwnd) / 96.0;
  }

  /// 面板窗口在逻辑像素里的位置和大小，四舍五入成整数。info 报的就是这几个数，click 也按它们换算
  static Native.RECT LogicalRect(WinInfo panel, double scale) {
    Native.RECT r = new Native.RECT();
    r.Left = (int)Math.Round(panel.Rect.Left / scale, MidpointRounding.AwayFromZero);
    r.Top = (int)Math.Round(panel.Rect.Top / scale, MidpointRounding.AwayFromZero);
    r.Right = r.Left + (int)Math.Round(panel.Width / scale, MidpointRounding.AwayFromZero);
    r.Bottom = r.Top + (int)Math.Round(panel.Height / scale, MidpointRounding.AwayFromZero);
    return r;
  }

  /// 比面板矩形每边缩进 2 个物理像素的范围
  static Native.RECT Inner(Native.RECT source) {
    Native.RECT r = source;
    r.Left += 2;
    r.Top += 2;
    r.Right -= 2;
    r.Bottom -= 2;
    return r;
  }

  static bool Intersects(Native.RECT a, Native.RECT b) {
    return a.Left < b.Right && a.Right > b.Left && a.Top < b.Bottom && a.Bottom > b.Top;
  }

  /// 这个窗口在 area 范围内会不会接到鼠标。
  ///
  /// 系统浮层、工具软件的覆盖层永远盖在所有窗口上面，却既不接收点击也看不见（Windows 没有 macOS 那样的层级），
  /// 所以直接问系统：在它和 area 重叠的范围里取 3x3 个点，WindowFromPoint 一次都没返回它，就当它不接收鼠标。
  static bool TakesMouse(WinInfo w, Native.RECT area) {
    Native.RECT r = w.Rect;
    r.Left = Math.Max(r.Left, area.Left);
    r.Top = Math.Max(r.Top, area.Top);
    r.Right = Math.Min(r.Right, area.Right);
    r.Bottom = Math.Min(r.Bottom, area.Bottom);
    for (int i = 0; i < 3; i++) {
      for (int j = 0; j < 3; j++) {
        Native.POINT p = new Native.POINT();
        p.X = r.Left + (r.Right - r.Left - 1) * i / 2;
        p.Y = r.Top + (r.Bottom - r.Top - 1) * j / 2;
        IntPtr hit = Native.WindowFromPoint(p);
        // 命中的可能是它的子窗口（例如面板里的网页），比较各自的顶层窗口
        if (hit != IntPtr.Zero && Native.GetAncestor(hit, 2) == w.Hwnd) return true; // GA_ROOT
      }
    }
    return false;
  }

  /// 与面板范围重叠的窗口，从前往后。面板和棋盘格窗口自己一定在名单里，
  /// 其它的窗口只有“在面板范围内会接到鼠标”才算数（见 TakesMouse）。
  static List<WinInfo> Overlapping(WinInfo panel, WinInfo backdrop, Native.RECT area, bool onlyTakingMouse) {
    return OnScreenWindows().Where(delegate(WinInfo w) {
      if (!Intersects(w.Rect, area)) return false;
      w.TakesMouse = w.Hwnd == panel.Hwnd || w.Hwnd == backdrop.Hwnd || TakesMouse(w, area);
      return !onlyTakingMouse || w.TakesMouse;
    }).ToList();
  }

  static bool OrderOk(WinInfo panel, WinInfo backdrop, List<WinInfo> overlap) {
    return overlap.Count >= 2 && overlap[0].Hwnd == panel.Hwnd && overlap[1].Hwnd == backdrop.Hwnd
      && backdrop.Contains(panel.Rect);
  }

  /// 面板矩形范围内，从前往后必须先遇到面板、再遇到棋盘格窗口，并且棋盘格窗口完全盖住这个范围。
  /// 这样截屏和合成点击只会碰到这两个窗口。
  static void AssertOnlyOurWindows(WinInfo panel, WinInfo backdrop) {
    List<WinInfo> overlap = Overlapping(panel, backdrop, Inner(panel.Rect), true);
    if (!OrderOk(panel, backdrop, overlap)) {
      // 棋盘格窗口不置顶，别的应用在前台时会被挡住：把它提到普通窗口的最前面（不激活）。面板是置顶窗口，本来就在它上面
      Native.SetWindowPos(backdrop.Hwnd, IntPtr.Zero, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
      Thread.Sleep(100);
      overlap = Overlapping(panel, backdrop, Inner(panel.Rect), true);
    }
    if (!OrderOk(panel, backdrop, overlap)) {
      List<WinInfo> seen = Overlapping(panel, backdrop, Inner(panel.Rect), false);
      throw new ToolError("面板矩形范围内不只是面板和棋盘格窗口。从前往后："
        + string.Join("; ", seen.Take(6).Select(delegate(WinInfo w) { return w.Describe(); }).ToArray()));
    }
  }

  static string TitleOf(IntPtr hwnd) {
    StringBuilder text = new StringBuilder(256);
    Native.GetWindowText(hwnd, text, text.Capacity);
    return text.ToString();
  }

  static string ClassOf(IntPtr hwnd) {
    StringBuilder text = new StringBuilder(256);
    Native.GetClassName(hwnd, text, text.Capacity);
    return text.ToString();
  }

  static string ProcessName(uint pid) {
    try {
      using (Process p = Process.GetProcessById((int)pid)) return p.ProcessName;
    } catch (ArgumentException) {
      // 进程已经不在了
    } catch (InvalidOperationException) {
      // 取不到进程信息
    }
    return "?";
  }

  // ---- 截屏 ----

  /// 截取屏幕上一块区域（物理像素）。CAPTUREBLT 让分层窗口也被截进来，不加的话这类窗口在截图里是缺失的
  static Bitmap CaptureScreen(int x, int y, int width, int height) {
    Bitmap bmp = new Bitmap(width, height, PixelFormat.Format32bppRgb);
    using (Graphics g = Graphics.FromImage(bmp)) {
      IntPtr hdc = g.GetHdc();
      IntPtr screen = Native.GetDC(IntPtr.Zero);
      try {
        if (!Native.BitBlt(hdc, 0, 0, width, height, screen, x, y, SRCCOPY | CAPTUREBLT)) {
          throw new ToolError("截屏失败（BitBlt），错误码 " + Marshal.GetLastWin32Error());
        }
      } finally {
        Native.ReleaseDC(IntPtr.Zero, screen);
        g.ReleaseHdc(hdc);
      }
    }
    return bmp;
  }

  // ---- 键盘 / 鼠标 ----

  static Dictionary<string, ushort> CreateKeyCodes() {
    Dictionary<string, ushort> codes = new Dictionary<string, ushort>();
    codes["space"] = 0x20;
    codes["return"] = 0x0D;
    codes["escape"] = 0x1B;
    codes["down"] = 0x28;
    codes["up"] = 0x26;
    codes["alt"] = 0x12;
    codes["delete"] = 0x08; // 退格。macOS 版的 delete（kVK_Delete）也是退格
    return codes;
  }

  static readonly Dictionary<string, ushort> KeyCodes = CreateKeyCodes();

  /// 方向键是“扩展键”：要在扫描码前面多带一个标志，不带的话系统会把它们当成小键盘上的键
  static bool IsExtended(ushort vk) {
    return vk == 0x28 || vk == 0x26;
  }

  static int InputSize() {
    return Marshal.SizeOf(typeof(Native.INPUT));
  }

  static void Key(ushort vk, bool down) {
    Native.INPUT[] input = new Native.INPUT[1];
    input[0].Type = 1; // INPUT_KEYBOARD
    input[0].U.Ki.WVk = vk;
    input[0].U.Ki.DwFlags = (down ? 0u : KEYEVENTF_KEYUP) | (IsExtended(vk) ? KEYEVENTF_EXTENDEDKEY : 0u);
    Native.SendInput(1, input, InputSize());
  }

  /// 按一次 Alt+空格。节奏和 macOS 版一样：键和键之间留 20 毫秒，交给系统处理
  static void Hotkey() {
    Key(0x12, true); // VK_MENU
    SleepPrecise(20);
    Key(0x20, true); // VK_SPACE
    SleepPrecise(20);
    Key(0x20, false);
    Key(0x12, false);
  }

  /// 逐个字符打字：按 Unicode 码元发，不经过键盘布局，中文也能直接打进去
  static void TypeText(string text) {
    for (int i = 0; i < text.Length; i++) {
      for (int pass = 0; pass < 2; pass++) {
        Native.INPUT[] input = new Native.INPUT[1];
        input[0].Type = 1;
        input[0].U.Ki.WScan = text[i];
        input[0].U.Ki.DwFlags = KEYEVENTF_UNICODE | (pass == 1 ? KEYEVENTF_KEYUP : 0u);
        Native.SendInput(1, input, InputSize());
      }
      SleepPrecise(15);
    }
  }

  static Native.POINT CursorPos() {
    Native.POINT p;
    Native.GetCursorPos(out p);
    return p;
  }

  static void Move(int x, int y) {
    Native.SetCursorPos(x, y);
  }

  static void Button(uint flags) {
    Native.INPUT[] input = new Native.INPUT[1];
    input[0].Type = 0; // INPUT_MOUSE
    input[0].U.Mi.DwFlags = flags;
    Native.SendInput(1, input, InputSize());
  }

  /// x, y 是逻辑像素：按面板窗口的位置和缩放比例换算成屏幕上的物理像素
  static Native.POINT ToPhysical(double x, double y, WinInfo panel) {
    Native.RECT logical = LogicalRect(panel, ScaleOf(panel));
    Native.POINT p = new Native.POINT();
    p.X = panel.Rect.Left + (int)Math.Round((x - logical.Left) * ScaleOf(panel), MidpointRounding.AwayFromZero);
    p.Y = panel.Rect.Top + (int)Math.Round((y - logical.Top) * ScaleOf(panel), MidpointRounding.AwayFromZero);
    return p;
  }

  // ---- 输入法 ----

  /// 输入法的编号：键盘布局的句柄写成 8 位十六进制，后四位是语言（00000409 是英语，00000804 是中文）
  static string FormatLayout(IntPtr layout) {
    return unchecked((uint)(long)layout).ToString("X8", CultureInfo.InvariantCulture);
  }

  /// 当前输入法：前台窗口那个线程正在用的键盘布局
  static string InputSourceId() {
    uint pid;
    uint thread = Native.GetWindowThreadProcessId(Native.GetForegroundWindow(), out pid);
    return FormatLayout(Native.GetKeyboardLayout(thread));
  }

  /// 切到指定编号的输入法：让前台窗口换键盘布局。测试结束时用它把输入法恢复原样
  static void SelectInputSource(string number) {
    uint parsed;
    if (number.Length != 8 || !uint.TryParse(number, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out parsed)) {
      throw new ToolError("输入法编号要写成 8 位十六进制，例如 00000804：" + number);
    }
    IntPtr layout = Native.LoadKeyboardLayout(number, KLF_NOTELLSHELL);
    if (layout == IntPtr.Zero) throw new ToolError("系统里没有编号为 " + number + " 的输入法");
    IntPtr foreground = Native.GetForegroundWindow();
    if (foreground == IntPtr.Zero || !Native.PostMessage(foreground, WM_INPUTLANGCHANGEREQUEST, IntPtr.Zero, layout)) {
      throw new ToolError("切换输入法失败");
    }
    Thread.Sleep(200);
    Console.Out.WriteLine("输入法现在是 " + InputSourceId());
  }

  // ---- info ----

  static void Info(uint pid) {
    IntPtr foreground = Native.GetForegroundWindow();
    uint foregroundPid;
    uint foregroundThread = Native.GetWindowThreadProcessId(foreground, out foregroundPid);
    bool mine = foreground != IntPtr.Zero && foregroundPid == pid;
    Console.Out.WriteLine("前台应用：" + (foreground == IntPtr.Zero ? "?" : ProcessName(foregroundPid)) + (mine ? "（就是面板应用）" : ""));

    WinInfo panel = FindPanel(pid);
    if (panel != null) {
      double scale = ScaleOf(panel);
      Native.RECT logical = LogicalRect(panel, scale);
      Console.Out.WriteLine("面板：在屏幕上 (" + logical.Left + "," + logical.Top + ") " + (logical.Right - logical.Left) + "x"
        + (logical.Bottom - logical.Top) + " 逻辑像素；物理像素 " + panel.RectText() + "，缩放 " + F(scale));
    } else {
      Console.Out.WriteLine("面板：不在屏幕上");
    }

    // 除了面板，这个应用名下还有没有别的窗口在屏幕上（tao 自己的辅助窗口不算，见 TaoHelperClass）
    List<WinInfo> others = OnScreenWindows().Where(delegate(WinInfo w) {
      return w.Pid == pid && w.Title != PanelTitle && w.Cls != TaoHelperClass;
    }).ToList();
    string[] described = others.Select(delegate(WinInfo w) { return "「" + w.Title + "」" + w.RectText(); }).ToArray();
    Console.Out.WriteLine("其他窗口：" + others.Count + (others.Count == 0 ? "" : " " + string.Join(" ", described)));

    string focus = "没有（应用不在前台，或者没有窗口）";
    if (mine && foregroundThread != 0) {
      Native.GUITHREADINFO gui = new Native.GUITHREADINFO();
      gui.cbSize = Marshal.SizeOf(typeof(Native.GUITHREADINFO));
      if (Native.GetGUIThreadInfo(foregroundThread, ref gui) && gui.HwndFocus != IntPtr.Zero) {
        // 键盘焦点在面板里的网页上：记下它的类名，看得出焦点是不是落在网页里
        focus = TitleOf(gui.HwndFocus) + "（键盘焦点在 " + ClassOf(gui.HwndFocus) + "）";
      }
    }
    Console.Out.WriteLine("焦点窗口：" + focus);
    Console.Out.WriteLine("当前输入法：" + InputSourceId());
  }

  // ---- click ----

  /// 移到目标点，等一会儿，再点一下，最后把光标放回原处
  static void Click(double x, double y) {
    WinInfo panel = OnScreenWindows().FirstOrDefault(delegate(WinInfo w) { return w.Title == PanelTitle; });
    if (panel == null) throw new ToolError("面板不在屏幕上，不知道按哪个缩放比例换算坐标");
    Native.POINT target = ToPhysical(x, y, panel);
    Native.POINT origin = CursorPos();
    Move(target.X, target.Y);
    SleepPrecise(300); // 等面板根据新的光标位置决定是否忽略鼠标事件
    Button(MOUSEEVENTF_LEFTDOWN);
    SleepPrecise(40);
    Button(MOUSEEVENTF_LEFTUP);
    SleepPrecise(250);
    Move(origin.X, origin.Y);
  }

  // ---- shot ----

  static void Shot(uint pid, string output) {
    WinInfo panel = FindPanel(pid);
    if (panel == null) throw new ToolError("面板不在屏幕上");
    WinInfo backdrop = FindBackdrop();
    if (backdrop == null) throw new ToolError("找不到棋盘格窗口");
    AssertOnlyOurWindows(panel, backdrop);
    string path = Path.GetFullPath(output);
    Directory.CreateDirectory(Path.GetDirectoryName(path));
    using (Bitmap screen = CaptureScreen(panel.Rect.Left, panel.Rect.Top, panel.Width, panel.Height)) {
      screen.Save(path, ImageFormat.Png);
    }
    Console.Out.WriteLine("已截 " + panel.RectText() + "（物理像素）到 " + path);
  }

  // ---- flash ----

  /// 一帧的概况：面板窗口这时在不在屏幕上，矩形里最常见的那种颜色占多大比例
  sealed class Frame {
    public double At;
    public bool OnScreen;
    public double Uniform;
  }

  static Frame CaptureFrame(Native.RECT area, bool onScreen) {
    Frame frame = new Frame();
    using (Bitmap bmp = CaptureScreen(area.Left, area.Top, area.Right - area.Left, area.Bottom - area.Top)) {
      Raster raster = new Raster(bmp);
      // 颜色量化成每位 5 比特再数，避免抗锯齿和压缩噪声把同一种颜色拆成好几种
      Dictionary<int, int> histogram = new Dictionary<int, int>();
      int best = 0;
      for (int y = 0; y < raster.Height; y++) {
        for (int x = 0; x < raster.Width; x++) {
          int color = ((raster.R(x, y) >> 3) << 10) | ((raster.G(x, y) >> 3) << 5) | (raster.B(x, y) >> 3);
          int count;
          histogram.TryGetValue(color, out count);
          count++;
          histogram[color] = count;
          if (count > best) best = count;
        }
      }
      frame.Uniform = (double)best / (raster.Width * raster.Height);
    }
    frame.At = Now();
    frame.OnScreen = onScreen;
    return frame;
  }

  /// 几乎只有一种颜色的帧
  static bool Plain(Frame frame) {
    return frame.Uniform > 0.95;
  }

  /// 面板收起再唤出的过程中连续截帧，看有没有闪。连测五个周期。
  ///
  /// 只截面板正中心的一小块：截得快，一帧只要几毫秒，面板从出现到画好内容的那一两帧也来得及截到。
  /// 这块的边长比棋盘格的一格（40 像素）大，所以面板藏着的时候这块里一定有黑有白；
  /// 哪一帧几乎只剩一种颜色（全白、全黑），就是闪了。
  /// 返回没通过的项数。
  static int Flash(uint pid) {
    WinInfo panel = FindPanel(pid);
    if (panel == null) throw new ToolError("面板不在屏幕上");
    WinInfo backdrop = FindBackdrop();
    if (backdrop == null) throw new ToolError("找不到棋盘格窗口");
    AssertOnlyOurWindows(panel, backdrop);
    double scale = ScaleOf(panel);
    int side = Math.Max(1, (int)Math.Round(64 * scale));
    Native.RECT probe = new Native.RECT();
    probe.Left = panel.Rect.Left + panel.Width / 2 - side / 2;
    probe.Top = panel.Rect.Top + panel.Height / 2 - side / 2;
    probe.Right = probe.Left + side;
    probe.Bottom = probe.Top + side;
    Console.Out.WriteLine("面板矩形 " + panel.RectText() + " 物理像素（缩放 " + F(scale) + "），每帧只截中间 " + side + "x" + side + " 的一块");

    List<Frame> frames = new List<Frame>();
    List<double> presses = new List<double>();
    for (int cycle = 0; cycle < 5; cycle++) {
      Hotkey(); // 面板显示着，按快捷键会收起
      SleepPrecise(500);
      if (FindPanel(pid) != null) throw new ToolError("按了快捷键之后面板还在屏幕上");

      // 从按键前 60 毫秒截到按键后 260 毫秒
      double begin = Now();
      double pressedAt = begin;
      bool pressed = false;
      while (Now() - begin < 0.32) {
        if (!pressed && Now() - begin > 0.06) {
          pressedAt = Now();
          pressed = true;
          Hotkey();
        }
        frames.Add(CaptureFrame(probe, FindPanel(pid) != null));
      }
      presses.Add(pressedAt);
    }

    List<int> latencies = new List<int>();
    int plain = 0;
    int plainBefore = 0;
    foreach (double pressedAt in presses) {
      // 只看这一个周期里的帧
      List<Frame> inCycle = frames.Where(delegate(Frame f) { return f.At >= pressedAt - 0.05 && f.At <= pressedAt + 0.3; }).ToList();
      Frame appeared = inCycle.FirstOrDefault(delegate(Frame f) { return f.OnScreen; });
      if (appeared != null) {
        latencies.Add((int)((appeared.At - pressedAt) * 1000));
        // 面板出现之后（包括出现的那一帧）不应该有几乎只剩一种颜色的帧
        plain += inCycle.Where(delegate(Frame f) { return f.At >= appeared.At && Plain(f); }).Count();
      }
      // 按键之前那里是黑白棋盘格，本来就不该是纯色。这一项是为了确认这个测法本身有效
      plainBefore += inCycle.Where(delegate(Frame f) { return f.At < pressedAt && Plain(f); }).Count();
    }
    int shown = frames.Where(delegate(Frame f) { return f.OnScreen; }).Count();
    Console.Out.WriteLine("5 个周期一共截了 " + frames.Count + " 帧，平均每帧 "
      + (frames.Count == 0 ? 0 : (int)(1600.0 / frames.Count)) + " 毫秒；其中面板在屏幕上的有 " + shown + " 帧");
    Console.Out.WriteLine("面板出现之后（包括出现的那一帧）几乎只剩一种颜色的帧：" + plain + " 帧");
    Console.Out.WriteLine("按键之前（那里应当是黑白棋盘格）几乎只剩一种颜色的帧：" + plainBefore + " 帧（应当是 0，不是 0 说明这个测法本身不准）");
    if (latencies.Count == 0) {
      Console.Out.WriteLine("没捕捉到面板出现的画面");
    } else {
      string each = string.Join(", ", latencies.Select(delegate(int n) { return n.ToString(CultureInfo.InvariantCulture); }).ToArray());
      Console.Out.WriteLine("从按下快捷键到面板第一次出现在屏幕上：" + latencies.Min() + "–" + latencies.Max() + " 毫秒（各周期：" + each
        + "），精度受截帧间隔限制");
    }
    return (plain == 0 ? 0 : 1) + (plainBefore == 0 ? 0 : 1) + (latencies.Count == presses.Count ? 0 : 1);
  }

  // ---- 启动 / 结束 ----

  /// 启动一个程序（面板应用或者棋盘格窗口），可以带参数：标准输出和错误输出都写进日志文件，
  /// 不带控制台窗口。返回它的进程号。
  static uint Launch(string exe, string logPath, string[] arguments) {
    exe = Path.GetFullPath(exe);
    logPath = Path.GetFullPath(logPath);
    // 日志句柄要能被子进程继承，得带上“可继承”的属性
    Native.SECURITY_ATTRIBUTES inheritable = new Native.SECURITY_ATTRIBUTES();
    inheritable.nLength = Marshal.SizeOf(typeof(Native.SECURITY_ATTRIBUTES));
    inheritable.bInheritHandle = 1;
    const uint shareReadWrite = 3, createAlways = 2, openExisting = 3, attributesNormal = 0x80;
    IntPtr log = Native.CreateFile(logPath, 0x40000000, shareReadWrite, ref inheritable, createAlways, attributesNormal, IntPtr.Zero);
    if (log == new IntPtr(-1)) throw new ToolError("打不开日志文件 " + logPath + "，错误码 " + Marshal.GetLastWin32Error());
    IntPtr nul = Native.CreateFile("NUL", 0x80000000, shareReadWrite, ref inheritable, openExisting, attributesNormal, IntPtr.Zero);
    // 白名单里的句柄。这块内存要一直留到属性列表销毁：系统只是记下指针，不会自己拷贝。
    // 标准输出和标准错误用的是同一个句柄，名单里只能列一次（重复的话 CreateProcess 报“参数错误”）
    IntPtr handles = Marshal.AllocHGlobal(IntPtr.Size * 2);
    Marshal.WriteIntPtr(handles, 0, nul);
    Marshal.WriteIntPtr(handles, IntPtr.Size, log);
    IntPtr attributes = HandleWhitelist(handles, 2);
    int startupSize = Marshal.SizeOf(typeof(Native.STARTUPINFO));
    IntPtr startup = Marshal.AllocHGlobal(startupSize + IntPtr.Size); // STARTUPINFOEX：多一个属性列表指针
    try {
      StringBuilder commandLine = new StringBuilder("\"" + exe + "\"");
      foreach (string argument in arguments) commandLine.Append(" ").Append(argument);
      Native.STARTUPINFO si = new Native.STARTUPINFO();
      si.cb = startupSize + IntPtr.Size;
      si.dwFlags = 0x100; // STARTF_USESTDHANDLES
      si.hStdInput = nul;
      si.hStdOutput = log;
      si.hStdError = log;
      Marshal.StructureToPtr(si, startup, false);
      Marshal.WriteIntPtr(startup, startupSize, attributes);
      Native.PROCESS_INFORMATION pi;
      // CREATE_NO_WINDOW：调试版的应用是控制台程序，不要给它弹出控制台窗口；
      // EXTENDED_STARTUPINFO_PRESENT：启动信息是 STARTUPINFOEX
      const uint createNoWindow = 0x08000000, extendedStartupInfoPresent = 0x00080000;
      if (!Native.CreateProcessExtended(exe, commandLine, IntPtr.Zero, IntPtr.Zero, true, createNoWindow | extendedStartupInfoPresent,
        IntPtr.Zero, null, startup, out pi)) {
        throw new ToolError("启动失败：" + exe + "，错误码 " + Marshal.GetLastWin32Error());
      }
      Native.CloseHandle(pi.hThread);
      Native.CloseHandle(pi.hProcess);
      return pi.dwProcessId;
    } finally {
      Native.DeleteProcThreadAttributeList(attributes);
      Marshal.FreeHGlobal(attributes);
      Marshal.FreeHGlobal(handles);
      Marshal.FreeHGlobal(startup);
      Native.CloseHandle(nul);
      Native.CloseHandle(log);
    }
  }

  /// 句柄白名单：CreateProcess 时只让子进程继承列出的句柄，本工具的其它句柄一律不继承。
  /// 不能只靠“句柄自己可不可继承”：本工具的标准输出常常是个管道，调用方用 $(...) 取那一行进程号时，
  /// 程序只要握着这个管道，调用方就一直是“读完了但等不到结束”。
  /// handles 是一段连续存放句柄的内存，在属性列表销毁之前不能释放。
  /// 返回的属性列表用完要调 DeleteProcThreadAttributeList。
  static IntPtr HandleWhitelist(IntPtr handles, int count) {
    int size = 0;
    Native.InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size); // 先问需要多大
    IntPtr list = Marshal.AllocHGlobal(size);
    if (!Native.InitializeProcThreadAttributeList(list, 1, 0, ref size)) {
      Marshal.FreeHGlobal(list);
      throw new ToolError("初始化进程属性列表失败，错误码 " + Marshal.GetLastWin32Error());
    }
    if (!Native.UpdateProcThreadAttribute(list, 0, new IntPtr(0x00020002), handles, new IntPtr(IntPtr.Size * count),
      IntPtr.Zero, IntPtr.Zero)) { // ProcThreadAttributeHandleList
      Native.DeleteProcThreadAttributeList(list);
      Marshal.FreeHGlobal(list);
      throw new ToolError("设置句柄白名单失败，错误码 " + Marshal.GetLastWin32Error());
    }
    return list;
  }

  /// 进程还在不在
  static bool Alive(uint pid) {
    try {
      using (Process p = Process.GetProcessById((int)pid)) return !p.HasExited;
    } catch (ArgumentException) {
      return false; // 进程已经不在了
    } catch (InvalidOperationException) {
      return false;
    } catch (System.ComponentModel.Win32Exception) {
      return true; // 取不到信息（系统进程之类），但进程是在的
    }
  }

  /// 把进程加进待结束的名单，前提是它确实是面板应用或者棋盘格窗口（进程号可能已经被别的程序用上了）
  static void AddOwnProcess(List<Process> targets, uint pid) {
    try {
      Process p = Process.GetProcessById((int)pid);
      if ((p.ProcessName == "iam" || p.ProcessName == "backdrop") && !targets.Contains(p)) targets.Add(p);
      else p.Dispose();
    } catch (ArgumentException) {
      // 进程已经不在了
    } catch (InvalidOperationException) {
      // 取不到进程信息
    }
  }

  /// 关掉面板应用和棋盘格窗口：像用户点关闭一样发 WM_CLOSE，两秒内没退出的再强制结束
  static void Stop(uint pid) {
    List<Process> targets = new List<Process>();
    AddOwnProcess(targets, pid);
    foreach (WinInfo win in OnScreenWindows()) {
      if (win.Title == BackdropTitle) AddOwnProcess(targets, win.Pid);
    }
    foreach (Process p in targets) p.CloseMainWindow();
    Stopwatch wait = Stopwatch.StartNew();
    while (wait.ElapsedMilliseconds < 2000 && targets.Any(delegate(Process p) { return !p.HasExited; })) Thread.Sleep(50);
    foreach (Process p in targets) {
      if (!p.HasExited) p.Kill();
      p.Dispose();
    }
  }

  // ---- 入口 ----

  const string Usage = @"用法：
  windows-tool info         <pid>
  windows-tool hotkey
  windows-tool key          <return|escape|down|up|delete>
  windows-tool type         <文字>
  windows-tool click        <x> <y>
  windows-tool shot         <pid> <输出.png>
  windows-tool flash        <pid>
  windows-tool input-source [<编号>]
  windows-tool screen                        主显示器的宽和高（物理像素）
  windows-tool alive        <pid>
  windows-tool launch       <程序> <日志文件> [参数...]
  windows-tool stop         <pid>
";

  static int Run(string[] args) {
    string command = args.Length > 0 ? args[0] : "";
    switch (command) {
      case "info":
        if (args.Length == 2) {
          Info(Pid(args[1]));
          return 0;
        }
        break;
      case "hotkey":
        if (args.Length == 1) {
          Hotkey();
          return 0;
        }
        break;
      case "key":
        if (args.Length == 2) {
          ushort vk;
          if (!KeyCodes.TryGetValue(args[1], out vk)) throw new ToolError("不认识的键：" + args[1]);
          Key(vk, true);
          SleepPrecise(20);
          Key(vk, false);
          return 0;
        }
        break;
      case "type":
        if (args.Length == 2) {
          TypeText(args[1]);
          return 0;
        }
        break;
      case "click":
        if (args.Length == 3) {
          Click(Number(args[1]), Number(args[2]));
          return 0;
        }
        break;
      case "shot":
        if (args.Length == 3) {
          Shot(Pid(args[1]), args[2]);
          return 0;
        }
        break;
      case "flash":
        if (args.Length == 2) return Flash(Pid(args[1])) == 0 ? 0 : 1;
        break;
      case "input-source":
        if (args.Length == 1) {
          Console.Out.WriteLine(InputSourceId());
          return 0;
        }
        if (args.Length == 2) {
          SelectInputSource(args[1]);
          return 0;
        }
        break;
      case "screen":
        if (args.Length == 1) {
          // 主显示器的宽和高。这个进程按显示器的 DPI 感知，拿到的是物理像素
          Console.Out.WriteLine(Native.GetSystemMetrics(0) + " " + Native.GetSystemMetrics(1));
          return 0;
        }
        break;
      case "alive":
        if (args.Length == 2) return Alive(Pid(args[1])) ? 0 : 1;
        break;
      case "launch":
        if (args.Length >= 3) {
          Console.Out.WriteLine(Launch(args[1], args[2], args.Skip(3).ToArray()));
          return 0;
        }
        break;
      case "stop":
        if (args.Length == 2) {
          Stop(Pid(args[1]));
          return 0;
        }
        break;
    }
    Console.Error.WriteLine(Usage);
    return 64;
  }

  static int Main(string[] args) {
    // 这个工具按物理像素截屏、报缩放比例，所以告诉系统“DPI 缩放我自己处理”。必须在调用任何窗口接口之前
    try {
      Native.SetProcessDpiAwarenessContext(new IntPtr(-4)); // PER_MONITOR_AWARE_V2
    } catch (EntryPointNotFoundException) {
      // Windows 10 1703 之前没有这个接口
    }
    // 固定用 UTF-8 写标准输出和错误输出：测试脚本按中文找输出行，不能跟着控制台的代码页变
    try {
      Console.OutputEncoding = new UTF8Encoding(false);
      Console.SetError(new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false)) { AutoFlush = true });
    } catch (IOException) {
    } catch (System.ComponentModel.Win32Exception) {
    }

    try {
      return Run(args);
    } catch (ToolError e) {
      Console.Error.WriteLine("error: " + e.Message);
      return 2;
    }
  }
}
