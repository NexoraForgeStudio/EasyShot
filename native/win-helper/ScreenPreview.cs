// One JPEG per "frame" request, UInt32BE length-prefixed on stdout.
// Synthetic self-tests exercise this pipeline without reading desktop pixels.
using System.Buffers.Binary;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using Windows.Foundation;
using Windows.Graphics.Imaging;
using Windows.Storage.Streams;

namespace EasyShot.Native;

internal static class ScreenPreview
{
  private const int MaxEdge = 8192;
  private const long MaxPixels = 16_000_000;

  public static void Run(string[] args)
  {
    try
    {
      if (args.Length is not (2 or 3) || !ulong.TryParse(args[0], NumberStyles.None, CultureInfo.InvariantCulture, out _)
        || !int.TryParse(args[1], NumberStyles.None, CultureInfo.InvariantCulture, out var fps)
        || fps is not (15 or 30 or 60) || (args.Length == 3 && args[2] != "hidden"))
        throw new ArgumentException("无效的屏幕预览参数");
      var display = Monitors.Resolve(args[0]) ?? throw new InvalidOperationException("录制显示器已断开");
      var bounds = display.Bounds;
      using var surface = new Surface((int)bounds.Width, (int)bounds.Height);
      var parent = Win32.ParentProcessId();
      using var done = new ManualResetEventSlim(false);
      var watchdog = new Thread(() =>
      {
        while (!done.Wait(1000))
          if (parent != 0 && !Win32.ParentAlive(parent)) Environment.Exit(0);
      }) { Name = "easyshot.preview.parent", IsBackground = true };
      watchdog.Start();
      try
      {
        void Frame()
        {
          // An unplug/reconfigure must fail before BitBlt, never read stale
          // virtual-desktop coordinates that now belong to another display.
          var current = Monitors.Resolve(args[0]);
          if (current == null || current.Value.Device != display.Device || current.Value.Bounds != bounds)
            throw new InvalidOperationException("录制显示器配置已变化，请重新选择来源");
          surface.Capture(bounds, args.Length != 3);
          Protocol.WriteRaw(Packet(surface.Jpeg()));
        }
        Frame(); // First sample completes Electron's start handshake.
        while (true)
        {
          var line = Console.In.ReadLine();
          if (line == null || line == "stop") break;
          if (line != "frame") throw new ArgumentException("无效的屏幕采集控制指令");
          Frame();
        }
      }
      finally { done.Set(); watchdog.Join(); }
    }
    catch (Exception error) { Console.Error.WriteLine(error.Message); Environment.ExitCode = 1; }
  }

  internal static (int X, int Y) CursorOrigin(int x, int y, PixelRect bounds, uint hotspotX, uint hotspotY)
    => (checked(x - (int)bounds.X - (int)hotspotX), checked(y - (int)bounds.Y - (int)hotspotY));

  private static byte[] Packet(byte[] jpeg)
  {
    if (jpeg.Length < 4 || jpeg.Length > 8 * 1024 * 1024) throw new InvalidOperationException("屏幕帧编码失败或超过安全上限");
    var packet = new byte[4 + jpeg.Length];
    BinaryPrimitives.WriteUInt32BigEndian(packet.AsSpan(0, 4), (uint)jpeg.Length);
    jpeg.CopyTo(packet, 4);
    return packet;
  }

  private sealed class Surface : IDisposable
  {
    private IntPtr screen, memory, bitmap, previous, pixels;
    private readonly int width, height;

    internal Surface(int width, int height)
    {
      if (width <= 0 || height <= 0 || width > MaxEdge || height > MaxEdge || (long)width * height > MaxPixels)
        throw new ArgumentException("屏幕预览超过尺寸或 1600 万像素上限");
      this.width = width; this.height = height;
      try
      {
        screen = Win32.CreateDCW("DISPLAY", null, null, IntPtr.Zero);
        if (screen == IntPtr.Zero) throw new Win32Exception("无法取得显示器设备上下文");
        memory = Win32.CreateCompatibleDC(screen);
        if (memory == IntPtr.Zero) throw new Win32Exception("无法建立屏幕帧上下文");
        bitmap = Win32.CreateCompatibleBitmap(screen, width, height);
        if (bitmap == IntPtr.Zero) throw new Win32Exception("无法建立屏幕帧位图");
        previous = Win32.SelectObject(memory, bitmap);
        if (previous == IntPtr.Zero || previous == new IntPtr(-1)) throw new Win32Exception("无法选择屏幕帧位图");
        pixels = Marshal.AllocHGlobal(checked(width * height * 4));
      }
      catch { Dispose(); throw; }
    }

    internal void Capture(PixelRect bounds, bool showCursor)
    {
      if (!Win32.BitBlt(memory, 0, 0, width, height, screen, (int)bounds.X, (int)bounds.Y, Win32.SRCCOPY))
        throw new Win32Exception("屏幕帧采集失败");
      var cursor = new Win32.CURSORINFO { cbSize = (uint)Marshal.SizeOf<Win32.CURSORINFO>() };
      if (!showCursor || !Win32.GetCursorInfo(ref cursor) || (cursor.flags & 1) == 0) return;
      if (!Win32.GetIconInfo(cursor.hCursor, out var icon)) throw new Win32Exception("无法读取系统光标热点");
      try
      {
        var origin = CursorOrigin(cursor.ptScreenPos.X, cursor.ptScreenPos.Y, bounds, icon.xHotspot, icon.yHotspot);
        if (!Win32.DrawIconEx(memory, origin.X, origin.Y, cursor.hCursor, 0, 0, 0, IntPtr.Zero, 3))
          throw new Win32Exception("无法绘制系统光标");
      }
      finally
      {
        if (icon.hbmMask != IntPtr.Zero) Win32.DeleteObject(icon.hbmMask);
        if (icon.hbmColor != IntPtr.Zero) Win32.DeleteObject(icon.hbmColor);
      }
    }

    internal void Fill(uint color)
    {
      var brush = Win32.CreateSolidBrush(color);
      if (brush == IntPtr.Zero) throw new Win32Exception("无法创建自检画刷");
      try
      {
        var rect = new Win32.RECT { Right = width, Bottom = height };
        if (Win32.FillRect(memory, ref rect, brush) == 0) throw new Win32Exception("无法绘制自检位图");
      }
      finally { Win32.DeleteObject(brush); }
    }

    internal byte[] ReadPixels()
    {
      // GetDIBits requires that its bitmap is NOT selected into any DC.
      var selected = Win32.SelectObject(memory, previous);
      if (selected == IntPtr.Zero || selected == new IntPtr(-1)) throw new Win32Exception("无法释放屏幕帧位图选择");
      try
      {
        var header = new Win32.BITMAPINFOHEADER
        {
          biSize = (uint)Marshal.SizeOf<Win32.BITMAPINFOHEADER>(),
          biWidth = width, biHeight = -height, biPlanes = 1, biBitCount = 32,
        };
        if (Win32.GetDIBits(screen, bitmap, 0, (uint)height, pixels, ref header, 0) != (uint)height)
          throw new Win32Exception("屏幕帧编码失败");
        var bytes = new byte[checked(width * height * 4)];
        Marshal.Copy(pixels, bytes, 0, bytes.Length);
        return bytes;
      }
      finally
      {
        var restored = Win32.SelectObject(memory, bitmap);
        if (restored == IntPtr.Zero || restored == new IntPtr(-1)) throw new Win32Exception("无法恢复屏幕帧位图选择");
      }
    }

    internal byte[] Jpeg() => EncodeJpeg(ReadPixels(), width, height).GetAwaiter().GetResult();

    public void Dispose()
    {
      if (pixels != IntPtr.Zero) { Marshal.FreeHGlobal(pixels); pixels = IntPtr.Zero; }
      if (memory != IntPtr.Zero && previous != IntPtr.Zero && previous != new IntPtr(-1)) Win32.SelectObject(memory, previous);
      if (bitmap != IntPtr.Zero) { Win32.DeleteObject(bitmap); bitmap = IntPtr.Zero; }
      if (memory != IntPtr.Zero) { Win32.DeleteDC(memory); memory = IntPtr.Zero; }
      if (screen != IntPtr.Zero) { Win32.DeleteDC(screen); screen = IntPtr.Zero; }
    }
  }

  private static async Task<byte[]> EncodeJpeg(byte[] pixels, int width, int height)
  {
    using var stream = new InMemoryRandomAccessStream();
    var properties = new BitmapPropertySet { ["ImageQuality"] = new BitmapTypedValue(0.92f, PropertyType.Single) };
    var encoder = await BitmapEncoder.CreateAsync(BitmapEncoder.JpegEncoderId, stream, properties);
    encoder.SetPixelData(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Ignore, (uint)width, (uint)height, 96, 96, pixels);
    await encoder.FlushAsync();
    using var input = stream.AsStreamForRead();
    using var output = new MemoryStream();
    await input.CopyToAsync(output);
    return output.ToArray();
  }

  // No BitBlt, cursor query, window focus or desktop pixel capture in this test.
  internal static void SelfTest(bool stream = false)
  {
    try
    {
      byte[]? jpeg = null;
      // WIC/WinRT initialises process-wide graphics caches on its first use.
      // Compare repeated captures after that one-time initialisation.
      using (var warmup = new Surface(96, 64)) { warmup.Fill(0x003366CC); warmup.Jpeg(); }
      var before = Win32.GetGuiResources(Process.GetCurrentProcess().Handle, 0);
      for (var iteration = 0; iteration < 12; iteration++)
      {
        using var surface = new Surface(96, 64);
        surface.Fill(0x003366CC); // COLORREF: red CC, green 66, blue 33
        var pixels = surface.ReadPixels();
        if (pixels[0] != 0x33 || pixels[1] != 0x66 || pixels[2] != 0xCC) throw new InvalidOperationException("屏幕帧像素自检失败");
        jpeg = surface.Jpeg();
      }
      var after = Win32.GetGuiResources(Process.GetCurrentProcess().Handle, 0);
      if (after != before) throw new InvalidOperationException($"屏幕帧 GDI 资源自检失败（{before} → {after}）");
      if (CursorOrigin(-1800, -100, new PixelRect(-1920, -200, 1920, 1080), 7, 9) != (113, 91))
        throw new InvalidOperationException("系统光标热点自检失败");
      var packet = Packet(jpeg!);
      if (stream)
      {
        Protocol.WriteRaw(packet);
        while (Console.In.ReadLine() is { } line)
        {
          if (line == "stop") return;
          if (line != "frame") throw new ArgumentException("无效的屏幕采集控制指令");
          Protocol.WriteRaw(packet);
        }
        return;
      }
      Protocol.Emit(new { valid = true, width = 96, height = 64, gdiBefore = before, gdiAfter = after, cursorHotspot = true, jpeg = Convert.ToBase64String(jpeg!) });
    }
    catch (Exception error) { Console.Error.WriteLine(error.Message); Environment.ExitCode = 1; }
  }
}
