// Win32 surface used by the EasyShot Windows helper.
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

namespace EasyShot.Native;

internal static class Win32
{
  public const int WM_LBUTTONDOWN = 0x0201, WM_LBUTTONUP = 0x0202;
  public const int WM_RBUTTONDOWN = 0x0204, WM_RBUTTONUP = 0x0205;
  public const int WM_MBUTTONDOWN = 0x0207, WM_MBUTTONUP = 0x0208;
  public const int WM_MOUSEWHEEL = 0x020A, WM_XBUTTONDOWN = 0x020B, WM_XBUTTONUP = 0x020C;

  public const int WH_KEYBOARD_LL = 13, WH_MOUSE_LL = 14;
  public const int WM_KEYDOWN = 0x0100, WM_KEYUP = 0x0101, WM_SYSKEYDOWN = 0x0104, WM_SYSKEYUP = 0x0105;

  public const int GWL_STYLE = -16, GWL_EXSTYLE = -20;
  public const long WS_EX_TOOLWINDOW = 0x00000080, WS_EX_TRANSPARENT = 0x00000020, WS_EX_LAYERED = 0x00080000;
  public const long WS_CHILD = 0x40000000;

  public const int SW_HIDE = 0, SW_SHOW = 5;

  public const int VK_SHIFT = 0x10, VK_CONTROL = 0x11, VK_MENU_ALT = 0x122, VK_LWIN = 0x5B, VK_RWIN = 0x5C;

  public const int DWMWA_CLOAKED = 14, DWMWA_EXTENDED_FRAME_BOUNDS = 9;

  public const int MOUSEEVENTF_MOVE = 0x0001, MOUSEEVENTF_LEFTDOWN = 0x0002, MOUSEEVENTF_LEFTUP = 0x0004;
  public const int MOUSEEVENTF_ABSOLUTE = 0x8000, MOUSEEVENTF_VIRTUALDESK = 0x4000;
  public const int MOUSEEVENTF_WHEEL = 0x0800, MOUSEEVENTF_HWHEEL = 0x1000;
  public const int INPUT_MOUSE = 0;
  public const int WHEEL_DELTA = 120;

  public const int SM_XVIRTUALSCREEN = 76, SM_YVIRTUALSCREEN = 77;
  public const int SM_CXVIRTUALSCREEN = 78, SM_CYVIRTUALSCREEN = 79;

  public const uint MONITORINFOF_PRIMARY = 1;
  public const int MONITOR_DEFAULTTONEAREST = 2;

  public const uint WDA_NONE = 0, WDA_MONITOR = 1, WDA_EXCLUDEFROMCAPTURE = 0x11;

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }

  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X, Y; }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct MONITORINFOEX
  {
    public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szDevice;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct MSLLHOOKSTRUCT
  {
    public POINT pt; public uint mouseData; public uint mouseFlags; public uint time; public UIntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct KBDLLHOOKSTRUCT
  {
    public uint vkCode; public uint scanCode; public uint flags; public uint time; public UIntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT
  {
    public int dx, dy; public uint mouseData, dwFlags, time; public UIntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT { public uint type; public MOUSEINPUT mi; }

  [StructLayout(LayoutKind.Sequential)]
  public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }

  public delegate bool EnumWindowsProc(IntPtr window, IntPtr state);
  public delegate bool EnumMonitorsProc(IntPtr monitor, IntPtr device, IntPtr rect, IntPtr state);
  public delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);
  public delegate IntPtr WindowProc(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);

  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr state);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetShellWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr window, uint command);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr window, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out RECT rect);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr window, StringBuilder text, int maximum);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern IntPtr CreateWindowExW(uint exStyle, string className, string title, uint style,
    int x, int y, int width, int height, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr parameter);
  [DllImport("user32.dll")] public static extern bool DestroyWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowW(string? className, string? windowName);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowExW(IntPtr parent, IntPtr after, string? className, string? windowName);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr insertAfter, int x, int y, int width, int height, uint flags);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);

  [StructLayout(LayoutKind.Sequential)]
  public struct CURSORINFO { public uint cbSize; public uint flags; public IntPtr hCursor; public POINT ptScreenPos; }

  [DllImport("user32.dll")] public static extern bool GetCursorInfo(ref CURSORINFO info);
  [DllImport("user32.dll")] public static extern bool DrawIconEx(IntPtr device, int x, int y, IntPtr icon, int width, int height, uint frame, IntPtr brush, uint flags);
  [StructLayout(LayoutKind.Sequential)]
  public struct ICONINFO
  {
    [MarshalAs(UnmanagedType.Bool)] public bool fIcon;
    public uint xHotspot, yHotspot;
    public IntPtr hbmMask, hbmColor;
  }
  [DllImport("user32.dll")] public static extern bool GetIconInfo(IntPtr icon, out ICONINFO info);
  [DllImport("user32.dll")] public static extern int FillRect(IntPtr device, ref RECT rect, IntPtr brush);
  [DllImport("gdi32.dll")] public static extern IntPtr CreateSolidBrush(uint color);
  [DllImport("user32.dll")] public static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr SetWindowsHookExW(int idHook, HookProc callback, IntPtr module, uint threadId);
  [DllImport("user32.dll")] public static extern bool UnhookWindowsHookEx(IntPtr hook);
  [DllImport("user32.dll")] public static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern IntPtr GetMessageExtraInfo();
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
  // ByValTStr honours CharSet: without Unicode the 32 WCHAR device name would marshal as 32 ANSI bytes
  // and GetMonitorInfo would reject the undersized structure.
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool GetMonitorInfoW(IntPtr monitor, ref MONITORINFOEX info);
  [DllImport("user32.dll")] public static extern bool EnumDisplayMonitors(IntPtr device, IntPtr clip, EnumMonitorsProc callback, IntPtr state);
  [DllImport("user32.dll")] public static extern uint GetGuiResources(IntPtr process, uint flags);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] public static extern bool OpenIcon(IntPtr window);
  [DllImport("user32.dll")] public static extern void keybd_event(byte virtualKey, byte scanCode, uint flags, IntPtr extraInfo);
  public const byte VK_MENU = 0x12;
  public const uint KEYEVENTF_EXTENDEDKEY = 0x1, KEYEVENTF_KEYUP = 0x2;
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern short GetAsyncKeyState(int virtualKey);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint foreign, uint own, bool attach);

  // Drag-guard support: a window that keeps a mouse capture after a drop target went silent is the
  // one to send WM_CANCELMODE to. GetGUIThreadInfo reports the capture of a foreign thread, which
  // GetCapture cannot.
  public const int VK_LBUTTON = 0x01, VK_ESCAPE = 0x1B, WM_CANCELMODE = 0x001F;
  [StructLayout(LayoutKind.Sequential)]
  public struct GUITHREADINFO
  {
    public uint cbSize, flags;
    public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret;
    public RECT rcCaret;
  }
  [DllImport("user32.dll")] public static extern bool GetGUIThreadInfo(uint threadId, ref GUITHREADINFO info);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr GetModuleHandleW(string? name);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentProcessId();
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();

  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out RECT rect, int size);

  [DllImport("user32.dll")] public static extern bool SetWindowDisplayAffinity(IntPtr window, uint affinity);

  // The W entry points expect UTF-16; the default Ansi marshalling turns "DISPLAY" into bytes the API
  // reads as a corrupt wide string, so CreateDC silently fails.
  [DllImport("gdi32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr CreateDCW(string? driver, string? device, string? output, IntPtr init);
  [DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleDC(IntPtr device);
  [DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleBitmap(IntPtr device, int width, int height);
  [DllImport("gdi32.dll")] public static extern IntPtr SelectObject(IntPtr device, IntPtr Object);
  [DllImport("gdi32.dll")] public static extern bool BitBlt(IntPtr target, int x, int y, int width, int height, IntPtr source, int sourceX, int sourceY, uint raster);
  [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr Object);
  [DllImport("gdi32.dll")] public static extern bool DeleteDC(IntPtr device);

  public const uint SRCCOPY = 0x00CC0020;

  [StructLayout(LayoutKind.Sequential)]
  public struct BITMAPINFOHEADER
  {
    public uint biSize; public int biWidth, biHeight; public ushort biPlanes, biBitCount;
    public int biCompression, biSizeImage, biXPelsPerMeter, biYPelsPerMeter, biClrUsed, biClrImportant;
  }

  [DllImport("gdi32.dll")] public static extern int GetDIBits(IntPtr device, IntPtr bitmap, uint start, uint lines, IntPtr bits, ref BITMAPINFOHEADER header, uint usage);

  [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
  [DllImport("kernel32.dll")] public static extern bool GetExitCodeProcess(IntPtr process, out uint code);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
  public const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
  public const uint STILL_ACTIVE = 259;

  [StructLayout(LayoutKind.Sequential)]
  public struct PROCESS_BASIC_INFORMATION
  {
    public IntPtr ExitStatus, PebBaseAddress, AffinityMask, BasePriority, UniqueProcessId, InheritedFromUniqueProcessId;
  }

  [DllImport("ntdll.dll")] public static extern int NtQueryInformationProcess(IntPtr process, int informationClass, ref PROCESS_BASIC_INFORMATION information, int length, out int returned);
  public const int ProcessBasicInformation = 0;

  /// <summary>
  /// Electron closes the input helper with TerminateProcess rather than a stdin handshake, so the
  /// parent's process id is the only way to notice an EasyShot crash and stop monitoring silently.
  /// </summary>
  public static uint ParentProcessId()
  {
    var information = new PROCESS_BASIC_INFORMATION();
    var status = NtQueryInformationProcess(Process.GetCurrentProcess().Handle, ProcessBasicInformation, ref information,
      Marshal.SizeOf<PROCESS_BASIC_INFORMATION>(), out _);
    return status == 0 ? (uint)information.InheritedFromUniqueProcessId.ToInt64() : 0;
  }


  public static bool ParentAlive(uint pid)
  {
    if (pid == 0) return false;
    var handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
    if (handle == IntPtr.Zero) return false;
    try
    {
      if (!GetExitCodeProcess(handle, out var code)) return false;
      return code == STILL_ACTIVE;
    }
    finally { CloseHandle(handle); }
  }
}

internal static class WindowText
{
  public static void SelfTest()
  {
    const string title = "EasyShot 窗口标题测试 🖼";
    var window = Win32.CreateWindowExW(0, "STATIC", title, 0, 0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
    if (window == IntPtr.Zero) { Protocol.Fail("无法创建窗口标题自检"); return; }
    try
    {
      if (Read(window) != title) { Protocol.Fail("窗口标题 Unicode 自检失败"); return; }
      if (DesktopWindows.Stack([DesktopWindows.IdOf(window)]).Length != 1) { Protocol.Fail("窗口堆叠自检失败"); return; }
      Protocol.Emit(new { valid = true, title });
    }
    finally { Win32.DestroyWindow(window); }
  }

  public static string Read(IntPtr window)
  {
    var length = Win32.GetWindowTextLength(window);
    if (length <= 0) return string.Empty;
    var builder = new StringBuilder(length + 1);
    Win32.GetWindowText(window, builder, builder.Capacity);
    return builder.ToString().Trim();
  }
}
