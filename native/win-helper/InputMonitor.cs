// Global input monitoring for recording emphasis: clicks, shortcut chips and the pointer stream.
// Low-level hooks observe input before it reaches the focused app, need no elevation, and report
// gestures rather than typed characters, which keeps the promise the macOS build makes to users.
using System.Runtime.InteropServices;

namespace EasyShot.Native;

internal static class InputMonitor
{
  private const int LLMHF_INJECTED = 0x1;
  private const int LLKHF_INJECTED = 0x20;

  private static Win32.HookProc? mouseDelegate, keyboardDelegate;
  private static IntPtr mouseHook, keyboardHook;
  private static string sourceKind = "screen";
  private static string sourceId = "0";
  private static IntPtr sourceHandle;
  private static uint parentProcessId;
  private static volatile bool ready;
  private static volatile bool stopping;

  public static bool CanInstall()
  {
    var callback = new Win32.HookProc((code, message, info) => Win32.CallNextHookEx(IntPtr.Zero, code, message, info));
    var handle = Win32.SetWindowsHookExW(Win32.WH_KEYBOARD_LL, callback, Win32.GetModuleHandleW(null), 0);
    GC.KeepAlive(callback);
    if (handle == IntPtr.Zero) return false;
    Win32.UnhookWindowsHookEx(handle);
    return true;
  }

  public static void SelfTest()
  {
    Protocol.Emit(new
    {
      plain = (object?)Label(0x41, false, false, false, false) ?? null,
      shiftOnly = (object?)Label(0x41, false, false, true, false) ?? null,
      shortcut = (object?)Label(0x39, true, false, true, false) ?? null,
      unknown = (object?)Label(0x0300, true, false, false, false) ?? null,
      zoomLabel = Label(0x39, true, false, true, false) == "Ctrl+Shift+9",
      superIsCmd = Label(0x41, false, false, false, true) == "Cmd+A",
      numpadExcluded = KeyName(0x61, false) == null,
    });
  }

  public static void ScrollSelfTest()
  {
    static bool Valid(PixelRect rect) => new[] { rect.X, rect.Y, rect.Width, rect.Height }.All(double.IsFinite)
      && rect.X >= 0 && rect.Y >= 0 && rect.Width > 0 && rect.Height > 0 && rect.Right <= 1 && rect.Bottom <= 1;
    var window = new PixelRect(0, 0, 100, 100);
    double Center(double axis, PixelRect rect) => window.X + (rect.X + rect.Width / 2) * window.Width;
    var inside = new PixelRect(0.1, 0.1, 0.8, 0.8);
    Protocol.Emit(new
    {
      valid = Valid(inside),
      invalid = Valid(new PixelRect(0, 0, 0, 1)),
      outside = Valid(new PixelRect(0.5, 0, 1, 1)),
      centreInsideWindow = window.Contains(Center(0, inside), Center(0, inside)),
      wheelDeltaClampsLow = WheelDelta(0.001, 1000),
      wheelDeltaClampsHigh = WheelDelta(5, 4000),
      wheelDeltaNominal = WheelDelta(0.4, 900),
    });
  }

  /// <summary>Wheel travel in WHEEL_DELTA units: about 12 % of the selection
  /// by, converted to notches at the helper's 100-pixel-per-notch estimate.</summary>
  public static int WheelDelta(double normalizedHeight, double pixelHeight)
  {
    var pixels = Math.Max(1, Math.Min(500, normalizedHeight * pixelHeight * 0.12));
    return (int)Math.Clamp(Math.Round(pixels / 100), 1, 12) * 120;
  }

  private static string? Label(uint vk, bool ctrl, bool alt, bool shift, bool cmd)
  {
    var key = KeyName(vk, false);
    if (key == null) return null;
    if (!ctrl && !alt && !cmd) return null;
    var parts = new List<string>(4);
    if (cmd) parts.Add("Cmd");
    if (ctrl) parts.Add("Ctrl");
    if (alt) parts.Add("Alt");
    if (shift) parts.Add("Shift");
    parts.Add(key);
    return string.Join("+", parts);
  }

  private static string? KeyName(uint vk, bool _)
  {
    if (vk is >= 0x41 and <= 0x5A) return ((char)vk).ToString();
    if (vk is >= 0x30 and <= 0x39) return ((char)vk).ToString();
    return vk switch
    {
      0x0D => "Enter", 0x09 => "Tab", 0x20 => "Space", 0x1B => "Esc", 0x08 => "Backspace",
      0x25 => "Left", 0x27 => "Right", 0x28 => "Down", 0x26 => "Up",
      0xBB => "Equal", 0xBD => "Minus", 0xDB => "BracketLeft", 0xDD => "BracketRight",
      0xDE => "Quote", 0xBA => "Semicolon", 0xDC => "Backslash", 0xBC => "Comma", 0xBF => "Slash",
      0xBE => "Period", 0xC0 => "Backquote",
      _ => null,
    };
  }

  private static bool Held(int vk) => (Win32.GetAsyncKeyState(vk) & 0x8000) != 0;

  private static IntPtr MouseHook(int code, IntPtr message, IntPtr info)
  {
    if (code >= 0 && !stopping && message.ToInt64() is Win32.WM_LBUTTONDOWN or Win32.WM_RBUTTONDOWN or Win32.WM_MBUTTONDOWN or Win32.WM_XBUTTONDOWN)
    {
      var data = Marshal.PtrToStructure<Win32.MSLLHOOKSTRUCT>(info);
      if ((data.mouseFlags & LLMHF_INJECTED) == 0) EmitPointer("click", data.pt.X, data.pt.Y);
    }
    return Win32.CallNextHookEx(mouseHook, code, message, info);
  }

  private static IntPtr KeyboardHook(int code, IntPtr message, IntPtr info)
  {
    if (code >= 0 && !stopping && message.ToInt64() is Win32.WM_KEYDOWN or Win32.WM_SYSKEYDOWN)
    {
      var data = Marshal.PtrToStructure<Win32.KBDLLHOOKSTRUCT>(info);
      if ((data.flags & LLKHF_INJECTED) == 0)
      {
        var label = Label(data.vkCode, Held(Win32.VK_CONTROL), Held(Win32.VK_MENU) || Held(Win32.VK_MENU_ALT),
          Held(Win32.VK_SHIFT), Held(Win32.VK_LWIN) || Held(Win32.VK_RWIN));
        if (label != null)
        {
          Protocol.Emit(new { type = "shortcut", label });
          if (label == "Cmd+Shift+9" || label == "Ctrl+Shift+9") Protocol.Emit(new { type = "zoom" });
        }
      }
    }
    return Win32.CallNextHookEx(keyboardHook, code, message, info);
  }

  private static PixelRect? SourceBounds()
  {
    if (sourceKind == "window")
    {
      if (sourceHandle == IntPtr.Zero || !DesktopWindows.Bounds(sourceHandle, out var rect)) return null;
      return rect;
    }
    return Monitors.BoundsFor(sourceId);
  }

  private static void EmitPointer(string type, double x, double y)
  {
    var bounds = SourceBounds();
    if (bounds == null)
    {
      stopping = true;
      Protocol.Fail(sourceKind == "window" ? "录制窗口已关闭或无法取得窗口坐标" : "录制显示器已断开或无法取得坐标");
    }
    Protocol.Emit(new { type, x, y, bounds = bounds!.Value.Bounds() });
  }

  public static void Run(string kind, string id)
  {
    if (kind != "screen" && kind != "window")
    {
      Protocol.Emit(new { type = "error", error = "无效的原生输入来源" });
      return;
    }
    sourceKind = kind;
    sourceId = id;
    if (kind == "window")
    {
      sourceHandle = DesktopWindows.HandleOf(id);
      if (sourceHandle == IntPtr.Zero || DesktopWindows.ById(id) == null)
      {
        Protocol.Emit(new { type = "error", error = "无效的原生输入来源" });
        return;
      }
    }
    else if (Monitors.Resolve(id) == null)
    {
      Protocol.Emit(new { type = "error", error = "无效的原生输入来源" });
      return;
    }

    if (!CanInstall())
    {
      Protocol.Emit(new { type = "error", error = "无法创建全局输入监控。锁屏、UAC 安全桌面与桌面切换期间系统不交付输入；请在正常桌面会话中重试，或先手动显示目标窗口。" });
      return;
    }

    parentProcessId = Win32.ParentProcessId();
    var pump = new Thread(Pump) { Name = "easyshot.input", IsBackground = false };
    pump.Start();
    var pointer = new Thread(Heartbeat) { Name = "easyshot.pointer", IsBackground = true };
    pointer.Start();

    while (!stopping) Thread.Sleep(100);
    Environment.Exit(0);
  }

  // The hook callback is dispatched by the message loop of the thread that installed it.
  private static void Pump()
  {
    var instance = Win32.GetModuleHandleW(null);
    mouseDelegate = MouseHook;
    keyboardDelegate = KeyboardHook;
    mouseHook = Win32.SetWindowsHookExW(Win32.WH_MOUSE_LL, mouseDelegate, instance, 0);
    keyboardHook = Win32.SetWindowsHookExW(Win32.WH_KEYBOARD_LL, keyboardDelegate, instance, 0);
    if (mouseHook == IntPtr.Zero || keyboardHook == IntPtr.Zero)
    {
      Protocol.Emit(new { type = "error", error = "无法创建全局输入监控，请检查输入监控或辅助功能授权" });
      stopping = true;
      return;
    }
    ready = true;
    Protocol.Emit(new { type = "ready" });
    while (!stopping)
    {
      var result = GetMessageW(out var message, IntPtr.Zero, 0, 0);
      if (result == 0 || result == -1) break;
      TranslateMessage(ref message);
      DispatchMessageW(ref message);
    }
    stopping = true;
  }

  private static void Heartbeat()
  {
    while (!stopping)
    {
      if (!ready) { Thread.Sleep(20); continue; }
      if (parentProcessId != 0 && !Win32.ParentAlive(parentProcessId)) { stopping = true; Environment.Exit(0); return; }
      if (Win32.GetCursorPos(out var point)) EmitPointer("pointer", point.X, point.Y);
      Thread.Sleep(33);
    }
  }

  [DllImport("user32.dll")] private static extern int GetMessageW(out ThreadMessage message, IntPtr window, uint minimum, uint maximum);
  [DllImport("user32.dll")] private static extern bool TranslateMessage(ref ThreadMessage message);
  [DllImport("user32.dll")] private static extern IntPtr DispatchMessageW(ref ThreadMessage message);

  [StructLayout(LayoutKind.Sequential)]
  private struct ThreadMessage { public IntPtr window; public uint message; public IntPtr wParam, lParam; public uint time; public Win32.POINT point; }
}
