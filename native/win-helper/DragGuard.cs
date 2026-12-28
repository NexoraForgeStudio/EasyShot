// A Quick Access card leaves the panel through OLE `DoDragDrop`, which runs a modal loop on the
// Electron UI thread until the drop target answers. A remote-desktop / virtual-machine window answers
// over a virtual channel and can stay silent, which leaves that loop holding the mouse capture: the
// floating panel then receives no clicks at all and looks gone for the rest of the session.
//
// This guard runs as its own process on purpose — it has to work while EasyShot's main thread is
// blocked inside that loop. It watches the physical left button and, once the button has been released
// and nothing came back, cancels the drag so the app can carry on.
using System.Diagnostics;
using System.Runtime.InteropServices;

namespace EasyShot.Native;

internal static class DragGuard
{
  // A real drop is answered within milliseconds of the release; anything longer is a stalled target.
  private const int IdleBeforeCancelMs = 1500;
  private const int PollMs = 120;
  private const int HardLimitMs = 90_000;

  public static void Run(string parentText)
  {
    if (!int.TryParse(parentText, out var parent) || parent <= 0)
      throw new ArgumentException("无效的浮窗拖拽守护进程标识");

    // The parent closes this pipe the moment `startDrag` returns, so end-of-stream means "drag over,
    // nothing to do" — which is also what keeps a normal drag from ever being touched.
    var finished = Task.Run(() =>
    {
      try
      {
        var buffer = new byte[1];
        Console.OpenStandardInput().Read(buffer, 0, 1);
      }
      catch
      {
        // A broken pipe is just as good as a clean close here.
      }
    });

    var clock = Stopwatch.StartNew();
    var idleSince = -1L;
    while (clock.ElapsedMilliseconds < HardLimitMs)
    {
      if (finished.Wait(PollMs)) return;
      var held = (Win32.GetAsyncKeyState(Win32.VK_LBUTTON) & 0x8000) != 0;
      if (held) { idleSince = -1; continue; }
      if (idleSince < 0) { idleSince = clock.ElapsedMilliseconds; continue; }
      if (clock.ElapsedMilliseconds - idleSince < IdleBeforeCancelMs) continue;
      Cancel(parent);
      return;
    }
  }

  private static void Cancel(int parent)
  {
    // Escape is what a drop source watches for a user-requested cancel ...
    Win32.keybd_event((byte)Win32.VK_ESCAPE, 0, 0, IntPtr.Zero);
    Win32.keybd_event((byte)Win32.VK_ESCAPE, 0, Win32.KEYEVENTF_KEYUP, IntPtr.Zero);
    // ... and WM_CANCELMODE is the message that tells a window holding the mouse capture to release
    // it. Both are harmless when the drag already ended.
    foreach (var handle in Captures(parent)) Win32.PostMessageW(handle, Win32.WM_CANCELMODE, IntPtr.Zero, IntPtr.Zero);
    Win32.SendInput(1, [new Win32.INPUT { type = Win32.INPUT_MOUSE, mi = new Win32.MOUSEINPUT { dwFlags = Win32.MOUSEEVENTF_LEFTUP } }], Marshal.SizeOf<Win32.INPUT>());
  }

  // Every thread of the parent process that currently owns a mouse capture.
  private static List<IntPtr> Captures(int parent)
  {
    var handles = new List<IntPtr>();
    ProcessThreadCollection threads;
    try { threads = Process.GetProcessById(parent).Threads; }
    catch { return handles; }
    foreach (ProcessThread thread in threads)
    {
      var info = new Win32.GUITHREADINFO { cbSize = (uint)Marshal.SizeOf<Win32.GUITHREADINFO>() };
      try { if (!Win32.GetGUIThreadInfo((uint)thread.Id, ref info)) continue; }
      catch { continue; }
      if (info.hwndCapture != IntPtr.Zero) handles.Add(info.hwndCapture);
    }
    return handles;
  }
}
