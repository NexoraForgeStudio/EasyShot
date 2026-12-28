using System.Runtime.InteropServices;

namespace EasyShot.Native;

internal static class ScreenshotFolder
{
  // Windows' Known Folder API respects redirected/localised screenshot folders.
  // DONT_VERIFY returns the registered path even before the first screenshot
  // creates the directory. This command never creates or redirects it.
  private static readonly Guid Screenshots = new("B7BEDE81-DF94-4682-A7D8-57A52620B86F");

  internal static void Emit()
  {
    IntPtr pointer = IntPtr.Zero;
    try
    {
      var folder = Screenshots;
      var result = SHGetKnownFolderPath(ref folder, 0x00004000, IntPtr.Zero, out pointer);
      if (result < 0) Marshal.ThrowExceptionForHR(result);
      var path = Marshal.PtrToStringUni(pointer);
      if (string.IsNullOrWhiteSpace(path) || !Path.IsPathFullyQualified(path))
        throw new InvalidOperationException("无法读取 Windows 系统截图目录");
      Protocol.Emit(new { path, exists = Directory.Exists(path) });
    }
    catch (Exception error)
    {
      Console.Error.WriteLine(error.Message);
      Protocol.Emit(new { error = "无法读取 Windows 系统截图目录，请手动添加截图保存文件夹" });
      Environment.ExitCode = 1;
    }
    finally { if (pointer != IntPtr.Zero) Marshal.FreeCoTaskMem(pointer); }
  }

  [DllImport("shell32.dll", PreserveSig = true)]
  private static extern int SHGetKnownFolderPath(ref Guid folder, uint flags, IntPtr token, out IntPtr path);
}
