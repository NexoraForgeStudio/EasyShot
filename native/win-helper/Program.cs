// EasyShot Windows native helper.
//
// One executable stands behind the three paths Electron spawns on macOS (easyshot-input,
// easyshot-desktop, easyshot-recording-screen). Every role is picked from the first argument, and the
// argument shapes are already mutually exclusive, so electron/input.ts, scroll-input.ts, desktop-mask.ts
// and recording-screen.ts keep working unchanged.
//
// Protocol, matching the Swift helpers:
//   screen <displayId> | window <hwnd>   NDJSON: ready, click, pointer, shortcut, zoom, error
//   --check                              {"allowed":bool}
//   --self-test                          input labelling contract
//   --scroll-self-test                   selection maths contract
//   --clipboard-self-test                Unicode CF_HDROP contract (does not touch clipboard)
//   --copy-file <path>                   {"copied":true}, file list for Explorer paste
//   --drag-guard <pid>                   no output; cancels a drag the drop target never answered
//   --screenshot-folder                  {path,exists}, read-only Known Folder lookup
//   --screen-self-test                   synthetic JPEG/GDI/hotspot self-test, no desktop capture
//   --screen-test-stream                 synthetic frame|stop stream, no desktop capture
//   --window-self-test                   hidden Unicode window-title test, no focus/capture
//   --window-stack <hwnd...>              requested handles in Z order, no pixels/titles
//   --pointer-position                   {x,y}, one read, no monitoring/input
//   --window-frame <hwnd>                one cursor-free WGC PNG, only selected window
//   --window-stream <hwnd>               stdout: "png <w> <h> <len>\n" + PNG, still only selected window
//                                        (stdin: frame|stop)
//   --window-frame-self-test             synthetic PNG only; no capture/GPU/input
//   --capture-windows                    [{id,name,bounds:{x,y,width,height}}]
//   --active-window                      {id,name,bounds:{x,y,width,height}}
//   --window-info <hwnd>                 {x,y,width,height}
//   --focus-window <hwnd>                {"focused":true}
//   --capture-displays                   [{id,device,bounds,primary}]
//   --scroll <hwnd> x y w h              ready, step, error  (stdin: step|stop)
//   --mask-desktop                       ready, error        (stdin: stop)
//   --unmask-desktop                     {"restored":n}
//   --exclude-window <hwnd> | --include-window <hwnd>   {"excluded":bool}
//   <displayId> <fps> [hidden]           stdout: UInt32BE length + JPEG   (stdin: frame|stop)

using System.Globalization;
using System.Text;
using EasyShot.Native;

// Console.Error otherwise follows the Windows OEM code page and destroys
// Chinese diagnostics when Electron decodes the pipe as UTF-8. Stdout framing
// remains exclusively controlled by Protocol.
Console.SetError(new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false)) { AutoFlush = true });

var argv = Environment.GetCommandLineArgs();
var command = argv.Length > 1 ? argv[1] : string.Empty;

if (ulong.TryParse(command, NumberStyles.None, CultureInfo.InvariantCulture, out _))
{
  ScreenPreview.Run(argv[1..]);
  return;
}

switch (command)
{
  case "--window-frame-self-test":
    if (argv.Length != 2) { Console.Error.WriteLine("无效的窗口取帧自测参数"); Environment.ExitCode = 1; return; }
    WindowSnapshot.SelfTest();
    return;

  case "--window-frame":
    if (argv.Length != 3) { Console.Error.WriteLine("无效的窗口取帧参数"); Environment.ExitCode = 1; return; }
    WindowSnapshot.Run(argv[2]);
    return;

  case "--window-stream":
    if (argv.Length != 3) { Console.Error.WriteLine("无效的窗口取帧参数"); Environment.ExitCode = 1; return; }
    WindowSnapshot.Stream(argv[2]);
    return;

  case "--pointer-position":
    if (argv.Length != 2 || !Win32.GetCursorPos(out var point))
    {
      Console.Error.WriteLine("无法读取指针位置");
      Environment.ExitCode = 1;
    }
    else Protocol.Emit(new { x = point.X, y = point.Y });
    return;

  case "--window-stack":
    try { Protocol.Emit(DesktopWindows.Stack(argv[2..])); }
    catch (Exception error) { Console.Error.WriteLine(error.Message); Environment.ExitCode = 1; }
    return;

  case "--screen-self-test":
    ScreenPreview.SelfTest();
    return;

  case "--screen-test-stream":
    ScreenPreview.SelfTest(true);
    return;

  case "--window-self-test":
    WindowText.SelfTest();
    return;

  case "--screenshot-folder":
    ScreenshotFolder.Emit();
    return;

  case "--clipboard-self-test":
    FileClipboard.SelfTest();
    return;

  case "--copy-file":
    try
    {
      if (argv.Length != 3) throw new ArgumentException("无效的录屏文件复制参数");
      FileClipboard.Copy(argv[2]);
      Protocol.Emit(new { copied = true });
    }
    catch (Exception error)
    {
      Console.Error.WriteLine(error.Message);
      Protocol.Emit(new { error = error.Message });
      Environment.ExitCode = 1;
    }
    return;

  case "--drag-guard":
    try
    {
      if (argv.Length != 3) throw new ArgumentException("无效的浮窗拖拽守护参数");
      DragGuard.Run(argv[2]);
    }
    catch (Exception error)
    {
      Console.Error.WriteLine(error.Message);
      Environment.ExitCode = 1;
    }
    return;

  case "screen":
  case "window":
    if (argv.Length != 3) { Protocol.Emit(new { type = "error", error = "无效的原生输入来源" }); return; }
    InputMonitor.Run(command, argv[2]);
    return;

  case "--check":
    Protocol.Emit(new { allowed = InputMonitor.CanInstall() });
    return;

  case "--self-test":
    InputMonitor.SelfTest();
    return;

  case "--scroll-self-test":
    InputMonitor.ScrollSelfTest();
    return;

  case "--capture-windows":
    EmitWindows();
    return;

  case "--active-window":
    var active = DesktopWindows.Foreign();
    if (active == null) { Protocol.Emit(new { type = "error", error = "没有找到可截取的当前窗口" }); return; }
    Protocol.Emit(new { id = active.Value.Id, name = active.Value.Title, bounds = active.Value.Bounds.Bounds() });
    return;

  case "--window-info":
    if (argv.Length != 3 || DesktopWindows.ById(argv[2]) is not { } info)
    {
      Protocol.Emit(new { type = "error", error = "目标窗口已关闭、最小化或无法读取坐标" });
      return;
    }
    Protocol.Emit(new { x = info.Bounds.X, y = info.Bounds.Y, width = info.Bounds.Width, height = info.Bounds.Height });
    return;

  case "--focus-window":
    Focus(argv.Length == 3 ? argv[2] : string.Empty);
    return;

  case "--capture-displays":
    Protocol.Emit(Monitors.All().Select(entry => new
    {
      id = entry.Id, device = entry.Device, primary = entry.Primary, bounds = entry.Bounds.Bounds(),
    }));
    return;

  case "--scroll":
    AutoScroll.Run(argv[2..]);
    return;

  case "--mask-desktop":
    DesktopMask.Run();
    return;

  case "--unmask-desktop":
    DesktopMask.ForceRestore();
    return;

  default:
    Protocol.Emit(new { type = "error", error = "未知的辅助程序调用" });
    Environment.Exit(1);
    return;
}

static void EmitWindows()
{
  var windows = DesktopWindows.Collect().Select(target => new
  {
    id = target.Id,
    name = string.Concat(target.Owner.AsSpan(0, Math.Min(160, target.Owner.Length)), " · ", target.Id),
    bounds = target.Bounds.Bounds(),
  });
  Protocol.Emit(windows);
}

static void Focus(string id)
{
  var target = DesktopWindows.ById(id);
  if (target == null)
  {
    Protocol.Emit(new { error = "所选窗口已关闭、最小化或无效" });
    Environment.Exit(1);
    return;
  }
  if (!DesktopWindows.Activate(target.Value.Handle))
  {
    Protocol.Emit(new { error = "所选窗口未能切换到前台，录制尚未开始" });
    Environment.Exit(1);
    return;
  }
  Protocol.Emit(new { focused = true });
}
