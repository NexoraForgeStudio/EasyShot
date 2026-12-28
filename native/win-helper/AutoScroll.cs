// Native auto-scroll for stitched captures: activate the target, park the cursor, then advance one
// wheel step per "step" line on stdin. Mirrors native/input.swift runScroll(), including the guards
// that stop the run when the user steals focus or nudges the mouse.
using System.Collections.Concurrent;
using System.Globalization;
using System.Runtime.InteropServices;

namespace EasyShot.Native;

internal static class AutoScroll
{
  // Small steps need many frames to cover a long page, so the count follows the smaller step while
  // the time cap and the 30000-pixel limit still bound the output.
  private const int MaxSteps = 200;
  private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(120);

  public static void Run(string[] args)
  {
    if (args.Length != 5
        || !ulong.TryParse(args[0], NumberStyles.None, CultureInfo.InvariantCulture, out var handleValue)
        || !TryDouble(args[1], out var x) || !TryDouble(args[2], out var y)
        || !TryDouble(args[3], out var width) || !TryDouble(args[4], out var height))
    {
      Protocol.Emit(new { type = "error", error = "无效的自动滚动参数" });
      return;
    }

    var selection = new PixelRect(x, y, width, height);
    if (!Normalised(selection))
    {
      Protocol.Emit(new { type = "error", error = "自动滚动选区必须位于目标窗口内" });
      return;
    }

    var window = new IntPtr(unchecked((long)handleValue));
    var target = DesktopWindows.ById(args[0]);
    if (target == null)
    {
      Protocol.Emit(new { type = "error", error = "目标窗口已关闭、最小化或无效" });
      return;
    }
    Win32.GetWindowThreadProcessId(window, out var pid);
    if (pid == Win32.GetCurrentProcessId())
    {
      Protocol.Emit(new { type = "error", error = "目标窗口已关闭、最小化或无效" });
      return;
    }

    var bounds = target.Value.Bounds;
    var point = new Win32.POINT
    {
      X = (int)Math.Round(bounds.X + (selection.X + selection.Width / 2) * bounds.Width),
      Y = (int)Math.Round(bounds.Y + (selection.Y + selection.Height / 2) * bounds.Height),
    };
    if (!Win32.GetCursorPos(out var original))
    {
      Protocol.Emit(new { type = "error", error = "无法读取原始指针位置，自动滚动未启动" });
      return;
    }
    var moved = false;

    void Restore()
    {
      if (!moved) return;
      if (!Win32.GetCursorPos(out var current)) throw new InvalidOperationException("无法读取停止时的指针位置");
      if (Math.Abs(current.X - point.X) < 3 && Math.Abs(current.Y - point.Y) < 3
          && !Win32.SetCursorPos(original.X, original.Y)) throw new InvalidOperationException("无法恢复原始指针位置");
    }

    DesktopWindows.Activate(window);
    Thread.Sleep(400);
    if (!DesktopWindows.OwnsPoint(target.Value, point.X, point.Y))
    {
      Protocol.Emit(new { type = "error", error = "所选窗口未在前台或选区被遮挡，请先显示目标窗口后重试" });
      return;
    }
    if (!Win32.SetCursorPos(point.X, point.Y))
    {
      Protocol.Emit(new { type = "error", error = "无法将指针移动到选区中心" });
      return;
    }
    moved = true;
    try
    {
      Protocol.Emit(new { type = "ready" });
      var parent = Win32.ParentProcessId();
      var commands = ReadLines();
      var deadline = DateTime.UtcNow + Timeout;
      var steps = 0;

      while (true)
      {
        if (parent != 0 && !Win32.ParentAlive(parent)) break;
        if (DateTime.UtcNow >= deadline) break;
        if (!commands.TryTake(out var line, 100)) continue;
        if (line == null || line == "stop") break;
        if (parent != 0 && !Win32.ParentAlive(parent)) break;
        if (line != "step" || steps >= MaxSteps || DateTime.UtcNow >= deadline)
        {
          Protocol.Emit(new { type = "error", error = "已停止：滚动请求无效、超出限制或超时" });
          break;
        }

        var current = DesktopWindows.ById(args[0]);
        Win32.GetCursorPos(out var cursor);
        var cursorDrifted = Math.Abs(cursor.X - point.X) >= 3 || Math.Abs(cursor.Y - point.Y) >= 3;
        if (current == null || current.Value.Bounds != bounds || cursorDrifted || !DesktopWindows.OwnsPoint(current.Value, point.X, point.Y))
        {
          Protocol.Emit(new { type = "error", error = "已停止：鼠标被移动、目标窗口被遮挡/移动/关闭或滚动请求无效" });
          break;
        }

        // Negative delta scrolls toward newer content, matching the macOS helper's wheel1: -amount.
        if (!PostWheel(-InputMonitor.WheelDelta(selection.Height, bounds.Height)))
        {
          Protocol.Emit(new { type = "error", error = "无法创建自动滚轮事件" });
          break;
        }
        steps++;
        Protocol.Emit(new { type = "step" });
      }
    }
    finally { Restore(); }
  }

  private static bool Normalised(PixelRect rect)
    => new[] { rect.X, rect.Y, rect.Width, rect.Height }.All(double.IsFinite)
      && rect.X >= 0 && rect.Y >= 0 && rect.Width > 0 && rect.Height > 0 && rect.Right <= 1 && rect.Bottom <= 1;

  private static bool TryDouble(string value, out double result)
    => double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out result);

  private static BlockingCollection<string?> ReadLines()
  {
    var queue = new BlockingCollection<string?>(16);
    new Thread(() =>
    {
      try { while (Console.In.ReadLine() is { } line) queue.Add(line); }
      catch { }
      queue.Add(null);
    }) { Name = "easyshot.scroll.stdin", IsBackground = true }.Start();
    return queue;
  }

  private static bool PostWheel(int delta)
  {
    // The cursor is already parked at the selection centre, so the wheel needs no coordinate flags:
    // it lands on whatever owns that pixel, exactly like a physical scroll.
    var input = new Win32.INPUT
    {
      type = Win32.INPUT_MOUSE,
      mi = new Win32.MOUSEINPUT { dwFlags = (uint)Win32.MOUSEEVENTF_WHEEL, mouseData = unchecked((uint)delta) },
    };
    return Win32.SendInput(1, [input], Marshal.SizeOf<Win32.INPUT>()) == 1;
  }
}
