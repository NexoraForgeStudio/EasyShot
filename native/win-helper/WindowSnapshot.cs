// Single-window WGC screenshot and the persistent single-window WGC stream that scrolling capture
// samples from. No monitor capture, thumbnail enumeration, cursor manipulation or fallback to
// desktop BitBlt.
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using Windows.Graphics.Imaging;
using Windows.Storage.Streams;
using Windows.Foundation.Metadata;

namespace EasyShot.Native;

internal static class WindowSnapshot
{
  public static void SelfTest()
  {
    try
    {
      const int width = 96, height = 64;
      var pixels = new byte[width * height * 4];
      for (var index = 0; index < pixels.Length; index += 4)
      { pixels[index] = 0x33; pixels[index + 1] = 0x66; pixels[index + 2] = 0xCC; pixels[index + 3] = 0xFF; }
      async Task<byte[]> Encode()
      {
        using var stream = new InMemoryRandomAccessStream();
        var encoder = await BitmapEncoder.CreateAsync(BitmapEncoder.PngEncoderId, stream);
        encoder.SetPixelData(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Ignore, width, height, 96, 96, pixels);
        await encoder.FlushAsync();
        using var input = stream.AsStreamForRead(); using var output = new MemoryStream();
        await input.CopyToAsync(output); return output.ToArray();
      }
      var bytes = Encode().GetAwaiter().GetResult();
      Protocol.Emit(new { valid = true, width, height, png = Convert.ToBase64String(bytes),
        cursorControl = ApiInformation.IsPropertyPresent("Windows.Graphics.Capture.GraphicsCaptureSession", "IsCursorCaptureEnabled"),
        borderControl = ApiInformation.IsPropertyPresent("Windows.Graphics.Capture.GraphicsCaptureSession", "IsBorderRequired") });
    }
    catch (Exception error) { Console.Error.WriteLine(error.Message); Environment.ExitCode = 1; }
  }
  [DllImport("combase.dll", ExactSpelling = true)] private static extern int RoInitialize(uint type);
  [DllImport("combase.dll", ExactSpelling = true)] private static extern void RoUninitialize();
  [DllImport("combase.dll", ExactSpelling = true)] private static extern int WindowsCreateString([MarshalAs(UnmanagedType.LPWStr)] string text, uint length, out IntPtr value);
  [DllImport("combase.dll", ExactSpelling = true)] private static extern int WindowsDeleteString(IntPtr value);
  [DllImport("combase.dll", ExactSpelling = true)] private static extern int RoGetActivationFactory(IntPtr name, ref Guid iid, out IntPtr factory);
  [DllImport("d3d11.dll", ExactSpelling = true)] private static extern int D3D11CreateDevice(IntPtr adapter, uint driverType, IntPtr software, uint flags,
    IntPtr featureLevels, uint count, uint version, out IntPtr device, out uint featureLevel, out IntPtr context);
  [DllImport("d3d11.dll", ExactSpelling = true)] private static extern int CreateDirect3D11DeviceFromDXGIDevice(IntPtr dxgi, out IntPtr device);

  private static unsafe GraphicsCaptureItem ItemForWindow(IntPtr window)
  {
    IntPtr name = IntPtr.Zero, factory = IntPtr.Zero, item = IntPtr.Zero;
    try
    {
      const string runtime = "Windows.Graphics.Capture.GraphicsCaptureItem";
      Marshal.ThrowExceptionForHR(WindowsCreateString(runtime, (uint)runtime.Length, out name));
      var interop = new Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356");
      Marshal.ThrowExceptionForHR(RoGetActivationFactory(name, ref interop, out factory));
      var iid = new Guid("79C3F95B-31F7-4EC2-A464-632EF5D30760");
      var table = *(IntPtr**)factory;
      // IUnknown's three slots precede IGraphicsCaptureItemInterop.CreateForWindow.
      var create = (delegate* unmanaged[Stdcall]<IntPtr, IntPtr, Guid*, IntPtr*, int>)table[3];
      Marshal.ThrowExceptionForHR(create(factory, window, &iid, &item));
      return GraphicsCaptureItem.FromAbi(item);
    }
    finally
    {
      if (item != IntPtr.Zero) Marshal.Release(item);
      if (factory != IntPtr.Zero) Marshal.Release(factory);
      if (name != IntPtr.Zero) WindowsDeleteString(name);
    }
  }

  private static IDirect3DDevice Device()
  {
    IntPtr native = IntPtr.Zero, context = IntPtr.Zero, dxgi = IntPtr.Zero, inspectable = IntPtr.Zero;
    try
    {
      // BGRA-capable hardware device; never substitute a screen-capture backend.
      Marshal.ThrowExceptionForHR(D3D11CreateDevice(IntPtr.Zero, 1, IntPtr.Zero, 0x20, IntPtr.Zero, 0, 7, out native, out _, out context));
      var iid = new Guid("54EC77FA-1377-44E6-8C32-88FD5F44C84C");
      Marshal.ThrowExceptionForHR(Marshal.QueryInterface(native, ref iid, out dxgi));
      Marshal.ThrowExceptionForHR(CreateDirect3D11DeviceFromDXGIDevice(dxgi, out inspectable));
      return WinRT.MarshalInterface<IDirect3DDevice>.FromAbi(inspectable);
    }
    finally
    {
      if (inspectable != IntPtr.Zero) Marshal.Release(inspectable);
      if (dxgi != IntPtr.Zero) Marshal.Release(dxgi);
      if (context != IntPtr.Zero) Marshal.Release(context);
      if (native != IntPtr.Zero) Marshal.Release(native);
    }
  }

  public static void Run(string id)
  {
    var initialized = RoInitialize(1); // MTA, balanced on this same calling thread.
    try
    {
      if (initialized < 0) Marshal.ThrowExceptionForHR(initialized);
      var bytes = Capture(id).GetAwaiter().GetResult();
      Protocol.WriteRaw(bytes);
    }
    catch (Exception error) { Console.Error.WriteLine($"原生窗口取帧失败：{error.Message}"); Environment.ExitCode = 1; }
    finally { if (initialized >= 0) RoUninitialize(); }
  }

  private static async Task<byte[]> Capture(string id)
  {
    if (!ulong.TryParse(id, NumberStyles.None, CultureInfo.InvariantCulture, out var handle) || handle == 0)
      throw new ArgumentException("无效的目标窗口标识");
    var target = DesktopWindows.ById(id) ?? throw new InvalidOperationException("目标窗口已关闭、最小化或无法读取");
    if (target.ProcessId == Win32.GetCurrentProcessId() || target.ProcessId == Win32.ParentProcessId()
      || Win32.GetAncestor(target.Handle, 2) != target.Handle) throw new InvalidOperationException("请选择其他应用的顶层窗口");
    if (!GraphicsCaptureSession.IsSupported()) throw new InvalidOperationException("当前 Windows 会话不支持原生窗口采集");
    if (!ApiInformation.IsPropertyPresent("Windows.Graphics.Capture.GraphicsCaptureSession", "IsCursorCaptureEnabled"))
      throw new InvalidOperationException("原生无光标窗口取帧需要 Windows 10 2004 或更高版本");
    var parent = Win32.ParentProcessId();
    using var done = new ManualResetEventSlim(false);
    var watchdog = new Thread(() =>
    {
      while (!done.Wait(250)) if (parent != 0 && !Win32.ParentAlive(parent)) Environment.Exit(1);
    }) { IsBackground = true, Name = "easyshot.window.capture.parent" };
    watchdog.Start();
    try
    {
      var item = ItemForWindow(target.Handle);
      var size = item.Size;
      if (size.Width < 8 || size.Height < 20 || size.Width > 8192 || size.Height > 8192 || (long)size.Width * size.Height > 16_000_000)
        throw new InvalidOperationException("原生窗口取帧超过尺寸或 1600 万像素上限");
      using var device = Device();
      using var pool = Direct3D11CaptureFramePool.CreateFreeThreaded(device, DirectXPixelFormat.B8G8R8A8UIntNormalized, 2, size);
      using var capture = pool.CreateCaptureSession(item);
      capture.IsCursorCaptureEnabled = false;
      if (capture.IsCursorCaptureEnabled) throw new InvalidOperationException("无法关闭窗口采集光标");
      // Windows draws a border around the captured window for as long as a WGC session runs. Scrolling
      // capture opens one session per frame, so that border blinks on every step; ask for borderless
      // capture where the OS supports it. Windows 10 and early Windows 11 builds lack the property, and
      // a policy that refuses it must not cost the frame, so the border is only a best effort.
      if (ApiInformation.IsPropertyPresent("Windows.Graphics.Capture.GraphicsCaptureSession", "IsBorderRequired"))
      {
#pragma warning disable CA1416 // Guarded by IsPropertyPresent above; the minimum OS stays Windows 10.
        try { capture.IsBorderRequired = false; } catch (Exception) { }
#pragma warning restore CA1416
      }
      var next = new TaskCompletionSource<Direct3D11CaptureFrame>(TaskCreationOptions.RunContinuationsAsynchronously);
      void Arrived(Direct3D11CaptureFramePool sender, object _)
      {
        try
        {
          var frame = sender.TryGetNextFrame();
          if (frame != null && !next.TrySetResult(frame)) frame.Dispose();
        }
        catch (Exception error) { next.TrySetException(error); }
      }
      void Closed(GraphicsCaptureItem sender, object _) => next.TrySetException(new InvalidOperationException("目标窗口已关闭"));
      pool.FrameArrived += Arrived; item.Closed += Closed;
      var claimed = false;
      try
      {
        capture.StartCapture();
        using var frame = await next.Task.WaitAsync(TimeSpan.FromSeconds(7));
        claimed = true;
        if (frame.ContentSize.Width != size.Width || frame.ContentSize.Height != size.Height)
          throw new InvalidOperationException("窗口尺寸发生变化，当前帧未保留");
        using var bitmap = await SoftwareBitmap.CreateCopyFromSurfaceAsync(frame.Surface, BitmapAlphaMode.Ignore);
        var current = DesktopWindows.ById(id);
        if (current == null || current.Value.ProcessId != target.ProcessId || current.Value.Bounds != target.Bounds)
          throw new InvalidOperationException("窗口已移动、关闭或调整大小，当前帧未保留");
        if (bitmap.PixelWidth != size.Width || bitmap.PixelHeight != size.Height) throw new InvalidOperationException("窗口表面尺寸无效");
        return await EncodePng(bitmap);
      }
      finally
      {
        pool.FrameArrived -= Arrived; item.Closed -= Closed;
        // If a frame raced the timeout, nobody owns its result. Cancel first so
        // any in-flight callback disposes its late frame instead of retaining it.
        if (!claimed)
        {
          next.TrySetCanceled();
          if (next.Task.IsCompletedSuccessfully) next.Task.Result.Dispose();
        }
      }
    }
    finally { done.Set(); watchdog.Join(); }
  }

  private static async Task<byte[]> EncodePng(SoftwareBitmap bitmap)
  {
    using var stream = new InMemoryRandomAccessStream();
    var encoder = await BitmapEncoder.CreateAsync(BitmapEncoder.PngEncoderId, stream);
    encoder.SetSoftwareBitmap(bitmap); await encoder.FlushAsync();
    if (stream.Size == 0 || stream.Size > 50 * 1024 * 1024) throw new InvalidOperationException("窗口 PNG 超过 50 MiB 或为空");
    using var input = stream.AsStreamForRead(); using var output = new MemoryStream();
    await input.CopyToAsync(output);
    return output.ToArray();
  }

  /// <summary>
  /// One WGC session kept warm for a single scrolling capture. A `frame` request answers with the
  /// newest composited frame, or the last PNG when the window has not repainted, so sampling the page
  /// does not pay device, item and session setup for every step.
  /// </summary>
  public static void Stream(string id)
  {
    var initialized = RoInitialize(1); // MTA, balanced on this same calling thread.
    try
    {
      if (initialized < 0) Marshal.ThrowExceptionForHR(initialized);
      using var stream = StreamSession.Open(id);
      while (true)
      {
        var line = Console.In.ReadLine();
        if (line == null || line == "stop") break;
        if (line != "frame") throw new ArgumentException("无效的窗口采集控制指令");
        stream.WriteFrame();
      }
    }
    catch (Exception error) { Console.Error.WriteLine($"原生窗口取帧失败：{error.Message}"); Environment.ExitCode = 1; }
    finally { if (initialized >= 0) RoUninitialize(); }
  }

  private sealed class StreamSession : IDisposable
  {
    // A repaint reaches the frame pool within a compositor tick or two. Waiting this long after a
    // request keeps a frame from before the scroll out of the stitch; a page that did not move has
    // nothing newer to offer, so its last PNG is still the correct answer.
    private static readonly TimeSpan FreshFrame = TimeSpan.FromMilliseconds(120);
    private static readonly TimeSpan FirstFrame = TimeSpan.FromSeconds(7);

    private readonly string id;
    private readonly uint processId;
    private readonly PixelRect bounds;
    private readonly int width, height;
    private readonly GraphicsCaptureItem item;
    private readonly IDirect3DDevice device;
    private readonly Direct3D11CaptureFramePool pool;
    private readonly GraphicsCaptureSession capture;
    private readonly SemaphoreSlim arrived = new(0, 1);
    private readonly ManualResetEventSlim done = new(false);
    private readonly Thread watchdog;
    private readonly object gate = new();
    private Direct3D11CaptureFrame? latest;
    private byte[]? cached;
    private bool closed;
    private Exception? failure;

    private StreamSession(string id, DesktopWindows.Target target, int width, int height,
      GraphicsCaptureItem item, IDirect3DDevice device, Direct3D11CaptureFramePool pool)
    {
      this.id = id; processId = target.ProcessId; bounds = target.Bounds;
      this.width = width; this.height = height;
      this.item = item; this.device = device; this.pool = pool;
      capture = pool.CreateCaptureSession(item);
      var parent = Win32.ParentProcessId();
      watchdog = new Thread(() =>
      {
        while (!done.Wait(250)) if (parent != 0 && !Win32.ParentAlive(parent)) Environment.Exit(1);
      }) { IsBackground = true, Name = "easyshot.window.stream.parent" };
    }

    internal static StreamSession Open(string id)
    {
      if (!ulong.TryParse(id, NumberStyles.None, CultureInfo.InvariantCulture, out var handle) || handle == 0)
        throw new ArgumentException("无效的目标窗口标识");
      var target = DesktopWindows.ById(id) ?? throw new InvalidOperationException("目标窗口已关闭、最小化或无法读取");
      if (target.ProcessId == Win32.GetCurrentProcessId() || target.ProcessId == Win32.ParentProcessId()
        || Win32.GetAncestor(target.Handle, 2) != target.Handle) throw new InvalidOperationException("请选择其他应用的顶层窗口");
      if (!GraphicsCaptureSession.IsSupported()) throw new InvalidOperationException("当前 Windows 会话不支持原生窗口采集");
      if (!ApiInformation.IsPropertyPresent("Windows.Graphics.Capture.GraphicsCaptureSession", "IsCursorCaptureEnabled"))
        throw new InvalidOperationException("原生无光标窗口取帧需要 Windows 10 2004 或更高版本");
      var item = ItemForWindow(target.Handle);
      var size = item.Size;
      if (size.Width < 8 || size.Height < 20 || size.Width > 8192 || size.Height > 8192 || (long)size.Width * size.Height > 16_000_000)
        throw new InvalidOperationException("原生窗口取帧超过尺寸或 1600 万像素上限");
      StreamSession? session = null;
      IDirect3DDevice? device = null;
      Direct3D11CaptureFramePool? pool = null;
      try
      {
        device = Device();
        pool = Direct3D11CaptureFramePool.CreateFreeThreaded(device, DirectXPixelFormat.B8G8R8A8UIntNormalized, 2, size);
        session = new StreamSession(id, target, size.Width, size.Height, item, device, pool);
        session.Start();
        return session;
      }
      catch
      {
        // Opening owns everything it created; a refusal must not leave a capture session behind.
        if (session != null) session.Dispose();
        else { pool?.Dispose(); device?.Dispose(); }
        throw;
      }
    }

    private void Start()
    {
      capture.IsCursorCaptureEnabled = false;
      if (capture.IsCursorCaptureEnabled) throw new InvalidOperationException("无法关闭窗口采集光标");
      if (ApiInformation.IsPropertyPresent("Windows.Graphics.Capture.GraphicsCaptureSession", "IsBorderRequired"))
      {
#pragma warning disable CA1416 // Guarded by IsPropertyPresent above; the minimum OS stays Windows 10.
        try { capture.IsBorderRequired = false; } catch (Exception) { }
#pragma warning restore CA1416
      }
      pool.FrameArrived += Arrived;
      item.Closed += Closed;
      watchdog.Start();
      try { capture.StartCapture(); }
      catch { pool.FrameArrived -= Arrived; item.Closed -= Closed; throw; }
    }

    internal void WriteFrame()
    {
      var png = NextPng();
      var header = Encoding.ASCII.GetBytes($"png {width} {height} {png.Length}\n");
      var packet = new byte[header.Length + png.Length];
      header.CopyTo(packet, 0); png.CopyTo(packet, header.Length);
      Protocol.WriteRaw(packet);
    }

    private byte[] NextPng()
    {
      VerifyWindow();
      var frame = WaitForFrame(cached == null ? FirstFrame : FreshFrame);
      byte[] png;
      if (frame == null)
      {
        lock (gate) png = cached ?? throw new InvalidOperationException("窗口画面尚未就绪");
      }
      else
      {
        using (frame)
        {
          if (frame.ContentSize.Width != width || frame.ContentSize.Height != height)
            throw new InvalidOperationException("窗口尺寸发生变化，请重新开始");
          using var bitmap = SoftwareBitmap.CreateCopyFromSurfaceAsync(frame.Surface, BitmapAlphaMode.Ignore).GetAwaiter().GetResult();
          if (bitmap.PixelWidth != width || bitmap.PixelHeight != height) throw new InvalidOperationException("窗口表面尺寸无效");
          png = EncodePng(bitmap).GetAwaiter().GetResult();
        }
        lock (gate) cached = png;
      }
      // The window must still sit where this session put it, or the next sample lands in the wrong
      // place and the stitch silently skips or repeats rows.
      VerifyWindow();
      return png;
    }

    private Direct3D11CaptureFrame? WaitForFrame(TimeSpan timeout)
    {
      var deadline = DateTime.UtcNow + timeout;
      while (true)
      {
        lock (gate)
        {
          if (failure != null) throw new InvalidOperationException(failure.Message, failure);
          if (latest != null) { var frame = latest; latest = null; return frame; }
        }
        var remaining = deadline - DateTime.UtcNow;
        if (remaining <= TimeSpan.Zero) return null;
        arrived.Wait(remaining);
      }
    }

    private void VerifyWindow()
    {
      var current = DesktopWindows.ById(id);
      if (current == null || current.Value.ProcessId != processId || current.Value.Bounds != bounds)
        throw new InvalidOperationException("窗口已移动、关闭或调整大小，请重新开始");
    }

    private void Arrived(Direct3D11CaptureFramePool sender, object _)
    {
      Direct3D11CaptureFrame? frame;
      try { frame = sender.TryGetNextFrame(); }
      catch (Exception error) { Fail(error); return; }
      if (frame == null) return;
      lock (gate)
      {
        if (closed || failure != null) { frame.Dispose(); return; }
        latest?.Dispose();
        latest = frame;
        Signal();
      }
    }

    private void Closed(GraphicsCaptureItem sender, object _) => Fail(new InvalidOperationException("目标窗口已关闭"));

    private void Fail(Exception error)
    {
      lock (gate)
      {
        if (closed || failure != null) return;
        failure = error;
        Signal();
      }
    }

    // Callers hold `gate`, which is what keeps the waiters and the releases in step.
    private void Signal()
    {
      if (arrived.CurrentCount == 0) arrived.Release();
    }

    public void Dispose()
    {
      lock (gate) closed = true;
      done.Set();
      if (watchdog.IsAlive) watchdog.Join();
      try { pool.FrameArrived -= Arrived; item.Closed -= Closed; } catch (Exception) { }
      Direct3D11CaptureFrame? frame;
      lock (gate) { frame = latest; latest = null; }
      frame?.Dispose();
      capture.Dispose();
      pool.Dispose();
      device.Dispose();
      done.Dispose();
    }
  }
}
