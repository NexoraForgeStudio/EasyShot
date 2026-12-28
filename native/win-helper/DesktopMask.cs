// Hide desktop icons for the duration of a capture, then put them back.
// macOS paints the wallpaper over the icon layer; the Windows equivalent hides SHELLDLL_DefView, which
// removes the icons while the wallpaper itself keeps rendering through Progman/WorkerW.
namespace EasyShot.Native;

internal static class DesktopMask
{
  private static readonly List<IntPtr> Layers = [];
  private static volatile bool restored;

  public static void Run()
  {
    var parent = Win32.ParentProcessId();
    foreach (var layer in IconLayers())
    {
      // Preserve a user's already-hidden desktop instead of enabling their icons on exit.
      if (!Win32.IsWindowVisible(layer)) continue;
      Win32.ShowWindow(layer, Win32.SW_HIDE);
      Layers.Add(layer);
    }
    if (Layers.Count == 0)
    {
      if (IconLayers().Count == 0)
      {
        Protocol.Emit(new { type = "error", error = "没有找到桌面图标层，桌面图标未遮蔽" });
        return;
      }
    }

    AppDomain.CurrentDomain.ProcessExit += (_, _) => Restore();
    var started = DateTime.UtcNow;

    // TerminateProcess skips ProcessExit, so the watchdog has to run ahead of the capture, not after it.
    var watchdog = new Thread(() =>
    {
      while (!restored)
      {
        if (DateTime.UtcNow - started >= TimeSpan.FromSeconds(10)) { Restore(); break; }
        if (parent != 0 && !Win32.ParentAlive(parent)) { Restore(); break; }
        Thread.Sleep(50);
      }
    }) { Name = "easyshot.mask.watchdog", IsBackground = true };

    // The frame must reach the screen before Electron reads the pixels; the macOS helper waits 150 ms.
    Thread.Sleep(150);
    Protocol.Emit(new { type = "ready" });
    watchdog.Start();

    var line = Console.In.ReadLine();
    if (line != null && line.Trim() != "stop") Protocol.Emit(new { type = "error", error = "无效的桌面遮蔽控制消息" });
    Restore();
    Environment.Exit(0);
  }

  public static void Restore()
  {
    if (restored) return;
    restored = true;
    foreach (var layer in Layers) Win32.ShowWindow(layer, Win32.SW_SHOW);
    Layers.Clear();
  }

  /// <summary>Emergency repair for a helper that was killed before it could restore the icon layer.</summary>
  public static int ForceRestore()
  {
    var layers = IconLayers();
    foreach (var layer in layers) Win32.ShowWindow(layer, Win32.SW_SHOW);
    Protocol.Emit(new { restored = layers.Count });
    return layers.Count;
  }

  private static List<IntPtr> IconLayers()
  {
    var found = new List<IntPtr>();
    var progman = Win32.FindWindowW("Progman", null);
    if (progman != IntPtr.Zero)
    {
      var view = Win32.FindWindowExW(progman, IntPtr.Zero, "SHELLDLL_DefView", null);
      if (view != IntPtr.Zero) found.Add(view);
    }
    if (found.Count > 0) return found;

    // With a sliding wallpaper the icon layer is reparented under a WorkerW window.
    Win32.EnumWindows((window, _) =>
    {
      var view = Win32.FindWindowExW(window, IntPtr.Zero, "SHELLDLL_DefView", null);
      if (view != IntPtr.Zero) found.Add(view);
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
