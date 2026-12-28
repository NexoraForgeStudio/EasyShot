// Electron resolves its display IDs to these native handles by physical geometry.
// Never silently fall back to the primary monitor: that could capture an unintended display.
using System.Globalization;
using System.Runtime.InteropServices;

namespace EasyShot.Native;

internal static class Monitors
{
  public readonly record struct Display(IntPtr Handle, string Device, PixelRect Bounds, bool Primary)
  {
    public string Id => ((ulong)Handle).ToString(CultureInfo.InvariantCulture);
  }

  public static List<Display> All()
  {
    var results = new List<Display>();
    Win32.EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (handle, device, clip, state) =>
    {
      var info = new Win32.MONITORINFOEX();
      info.cbSize = Marshal.SizeOf<Win32.MONITORINFOEX>();
      if (!Win32.GetMonitorInfoW(handle, ref info)) return true;
      results.Add(new Display(handle, info.szDevice ?? string.Empty, PixelRect.From(info.rcMonitor),
        (info.dwFlags & Win32.MONITORINFOF_PRIMARY) != 0));
      return true;
    }, IntPtr.Zero);
    return results;
  }

  public static Display? Resolve(string id)
  {
    var all = All();
    if (all.Count == 0) return null;
    if (ulong.TryParse(id, NumberStyles.None, CultureInfo.InvariantCulture, out var handle))
    {
      foreach (var entry in all)
        if (entry.Handle == new IntPtr(unchecked((long)handle))) return entry;
    }
    return null;
  }

  public static PixelRect BoundsFor(string id)
  {
    var display = Resolve(id);
    if (display != null) return display.Value.Bounds;
    throw new InvalidOperationException("录制显示器已断开");
  }
}
