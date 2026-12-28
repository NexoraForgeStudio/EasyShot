// Window identity: enumeration, foreground detection, bounds and activation.
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;

namespace EasyShot.Native;

internal static class DesktopWindows
{
  private const uint GA_ROOT = 2, GW_HWNDNEXT = 2;
  private const uint MAX_ID_DIGITS = 20;

  public readonly record struct Target(IntPtr Handle, uint ProcessId, string Title, string Owner, PixelRect Bounds)
  {
    public string Id => ((ulong)Handle).ToString(CultureInfo.InvariantCulture);
  }

  public static string IdOf(IntPtr window) => ((ulong)window).ToString(CultureInfo.InvariantCulture);

  public static IntPtr HandleOf(string id)
  {
    if (!ulong.TryParse(id, NumberStyles.None, CultureInfo.InvariantCulture, out var value)) return IntPtr.Zero;
    var candidate = new IntPtr(unchecked((long)value));
    return IsWindow(candidate) ? candidate : IntPtr.Zero;
  }

  // Return only explicitly requested handles in visual Z order. No window
  // names, content or unrelated rectangles are exposed by this diagnostic.
  public static object[] Stack(string[] ids)
  {
    if (ids.Length is < 1 or > 8 || ids.Distinct().Count() != ids.Length) throw new ArgumentException("无效的窗口堆叠查询");
    var wanted = ids.Select(HandleOf).ToHashSet();
    if (wanted.Contains(IntPtr.Zero)) throw new ArgumentException("窗口堆叠查询包含失效窗口");
    var result = new List<object>();
    Win32.EnumWindows((window, _) =>
    {
      if (wanted.Contains(window)) result.Add(new { id = IdOf(window), visible = Win32.IsWindowVisible(window), minimized = Win32.IsIconic(window) });
      return true;
    }, IntPtr.Zero);
    return result.ToArray();
  }

  [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr window);

  /// <summary>
  /// A window reaches the picker only when it is a root, visible, uncloaked top level with a title.
  /// UWP and suspended Store apps keep live but cloaked HWNDs, which would otherwise be picked and capture black.
  /// </summary>
  private static bool Qualifies(IntPtr window, uint ownProcessId, int minimumEdge)
  {
    if (window == IntPtr.Zero || !Win32.IsWindowVisible(window) || Win32.IsIconic(window)) return false;
    if (window == Win32.GetShellWindow()) return false;
    if (Win32.GetAncestor(window, GA_ROOT) != window) return false;

    var exStyle = (long)GetWindowLongPtr(window, Win32.GWL_EXSTYLE);
    if ((exStyle & Win32.WS_EX_TOOLWINDOW) != 0) return false;

    if (Win32.DwmGetWindowAttribute(window, Win32.DWMWA_CLOAKED, out int cloaked, sizeof(int)) == 0 && cloaked != 0) return false;

    if (!Bounds(window, out var rect) || rect.IsEmpty) return false;
    if (rect.Width < minimumEdge || rect.Height < minimumEdge) return false;
    // Minimised and virtual-desktop windows sit parked at -32000; they have live rects but no visible pixels.
    if (rect.Right <= VirtualScreen.X || rect.Bottom <= VirtualScreen.Y
      || rect.X >= VirtualScreen.Right || rect.Y >= VirtualScreen.Bottom) return false;

    var title = WindowText.Read(window);
    if (title.Length == 0) return false;

    Win32.GetWindowThreadProcessId(window, out var processId);
    if (processId == ownProcessId || processId == Win32.ParentProcessId()) return false;
    return true;
  }

  private static PixelRect? cachedVirtual;

  private static PixelRect VirtualScreen => cachedVirtual ??= new PixelRect(
    Win32.GetSystemMetrics(Win32.SM_XVIRTUALSCREEN), Win32.GetSystemMetrics(Win32.SM_YVIRTUALSCREEN),
    Win32.GetSystemMetrics(Win32.SM_CXVIRTUALSCREEN), Win32.GetSystemMetrics(Win32.SM_CYVIRTUALSCREEN));

  public static IntPtr GetWindowLongPtr(IntPtr window, int index)
  {
    if (IntPtr.Size == 8) return GetWindowLongPtr64(window, index);
    return GetWindowLong32(window, index);
  }

  [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] private static extern IntPtr GetWindowLong32(IntPtr window, int index);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] private static extern IntPtr GetWindowLongPtr64(IntPtr window, int index);

  /// <summary>DWM frame bounds exclude the invisible resize border, so the snapped rect matches what the user sees.</summary>
  public static bool Bounds(IntPtr window, out PixelRect rect)
  {
    if (Win32.DwmGetWindowAttribute(window, Win32.DWMWA_EXTENDED_FRAME_BOUNDS, out Win32.RECT frame, Marshal.SizeOf<Win32.RECT>()) == 0)
    {
      rect = PixelRect.From(frame);
      if (!rect.IsEmpty) return true;
    }
    if (!Win32.GetWindowRect(window, out var raw)) { rect = default; return false; }
    rect = PixelRect.From(raw);
    return !rect.IsEmpty;
  }

  private static string OwnerName(uint processId)
  {
    try
    {
      using var process = Process.GetProcessById((int)processId);
      var name = process.MainModule?.ModuleName ?? process.ProcessName;
      var stem = Path.GetFileNameWithoutExtension(name);
      return stem.Length > 0 ? stem : process.ProcessName;
    }
    catch { return "窗口"; }
  }

  private static Target Describe(IntPtr window)
  {
    Win32.GetWindowThreadProcessId(window, out var processId);
    Bounds(window, out var rect);
    var owner = OwnerName(processId);
    if (owner.Length > 160) owner = owner[..160];
    var title = WindowText.Read(window);
    if (title.Length > 160) title = title[..160];
    return new Target(window, processId, title, owner, rect);
  }

  public static List<Target> Collect(int maximum = 128)
  {
    var own = Win32.GetCurrentProcessId();
    var results = new List<Target>();
    Win32.EnumWindows((window, _) =>
    {
      if (results.Count >= maximum) return false;
      if (!Qualifies(window, own, 1)) return true;
      if (((ulong)window).ToString(CultureInfo.InvariantCulture).Length > MAX_ID_DIGITS) return true;
      results.Add(Describe(window));
      return true;
    }, IntPtr.Zero);
    return results;
  }

  /// <summary>
  /// Frontmost window that is not EasyShot's own shell. Z-order walks front to back, which is what the
  /// user is looking at; asking for the foreground window alone answers "EasyShot" right after a menu click.
  /// </summary>
  public static Target? Foreign()
  {
    var own = Win32.GetCurrentProcessId();
    var window = Win32.GetForegroundWindow();
    while (window != IntPtr.Zero)
    {
      if (Qualifies(window, own, 80)) return Describe(window);
      window = Win32.GetWindow(window, GW_HWNDNEXT);
    }
    // The foreground slot belongs to a shell element (start menu, task view); fall back to a z-order scan.
    Target? found = null;
    Win32.EnumWindows((candidate, _) =>
    {
      if (found != null) return false;
      if (!Qualifies(candidate, own, 80)) return true;
      found = Describe(candidate);
      return false;
    }, IntPtr.Zero);
    return found;
  }

  public static Target? ById(string id)
  {
    var window = HandleOf(id);
    if (window == IntPtr.Zero || !Win32.IsWindowVisible(window) || Win32.IsIconic(window)) return null;
    if (Win32.DwmGetWindowAttribute(window, Win32.DWMWA_CLOAKED, out int cloaked, sizeof(int)) == 0 && cloaked != 0) return null;
    return Bounds(window, out _) ? Describe(window) : null;
  }

  /// <summary>
  /// SetForegroundWindow is refused unless the caller owns the foreground, so a bare Alt tap satisfies
  /// the input-origin check without the target receiving a chord.
  /// </summary>
  public static bool Activate(IntPtr window)
  {
    if (Win32.IsIconic(window)) Win32.OpenIcon(window);
    if (Win32.GetForegroundWindow() == window) return true;

    var foreground = Win32.GetForegroundWindow();
    var ownThread = Win32.GetCurrentThreadId();
    var foregroundThread = foreground == IntPtr.Zero ? 0u : Win32.GetWindowThreadProcessId(foreground, out _);
    var targetThread = Win32.GetWindowThreadProcessId(window, out _);

    var attached = foregroundThread != 0 && Win32.AttachThreadInput(foregroundThread, ownThread, true);
    try
    {
      Win32.keybd_event(Win32.VK_MENU, 0, Win32.KEYEVENTF_EXTENDEDKEY, IntPtr.Zero);
      Win32.keybd_event(Win32.VK_MENU, 0, Win32.KEYEVENTF_EXTENDEDKEY | Win32.KEYEVENTF_KEYUP, IntPtr.Zero);
      BringWindowToTop(window);
      Win32.SetForegroundWindow(window);
      Thread.Sleep(300);
      if (Win32.GetForegroundWindow() == window) return true;
      if (targetThread != 0) SwitchToThisWindow(window, true);
      Thread.Sleep(200);
      return Win32.GetForegroundWindow() == window;
    }
    finally
    {
      if (attached) Win32.AttachThreadInput(foregroundThread, ownThread, false);
    }
  }

  [DllImport("user32.dll")] private static extern bool BringWindowToTop(IntPtr window);
  [DllImport("user32.dll")] private static extern void SwitchToThisWindow(IntPtr window, bool alternate);

  /// <summary>True when the window is the input owner at the point, not a transparent overlay on top of it.</summary>
  public static bool OwnsPoint(Target target, double x, double y)
  {
    if (Win32.GetForegroundWindow() != target.Handle) return false;
    var hit = Win32.WindowFromPoint(new Win32.POINT { X = (int)Math.Round(x), Y = (int)Math.Round(y) });
    if (hit == IntPtr.Zero) return false;
    var root = Win32.GetAncestor(hit, GA_ROOT);
    return root == target.Handle;
  }
}
