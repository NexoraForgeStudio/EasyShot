// Line-delimited JSON contract shared with electron/input.ts, electron/scroll-input.ts,
// electron/desktop-mask.ts and electron/recording-screen.ts.
using System.Text;
using System.Text.Json;

namespace EasyShot.Native;

internal static class Protocol
{
  private static readonly StreamWriter Channel = new(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
  private static readonly object Gate = new();
  // The macOS helpers write unescaped UTF-8; relaxed escaping keeps the Chinese error text readable in logs.
  private static readonly JsonSerializerOptions Options = new()
  {
    Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
  };

  public static void Emit(object value)
  {
    var text = JsonSerializer.Serialize(value, Options);
    lock (Gate) Channel.WriteLine(text);
  }

  public static void Fail(string message)
  {
    Emit(new { type = "error", error = message });
    Environment.Exit(1);
  }

  public static void WriteRaw(byte[] payload)
  {
    lock (Gate) Channel.BaseStream.Write(payload, 0, payload.Length);
  }
}

internal readonly record struct PixelRect(double X, double Y, double Width, double Height)
{
  public double Right => X + Width;
  public double Bottom => Y + Height;
  public bool IsEmpty => Width <= 0 || Height <= 0;
  public bool Contains(double x, double y) => x >= X && x < Right && y >= Y && y < Bottom;

  public static PixelRect From(Win32.RECT rect) => new(rect.Left, rect.Top, rect.Right - rect.Left, rect.Bottom - rect.Top);
  public object Bounds() => new { x = X, y = Y, width = Width, height = Height };
}
