using System.Buffers.Binary;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

namespace EasyShot.Native;

// CF_HDROP is a file-list clipboard format, not a URL or the video's bytes.
// Explorer and applications accepting pasted files can consume it directly.
internal static class FileClipboard
{
  private const uint DropFiles = 15;

  internal static byte[] FileList(string path)
  {
    if (!Path.IsPathFullyQualified(path) || path.Contains('\0'))
      throw new ArgumentException("无效的录屏文件路径");
    var names = Encoding.Unicode.GetBytes(path + "\0\0");
    var result = new byte[20 + names.Length];
    BinaryPrimitives.WriteUInt32LittleEndian(result.AsSpan(0, 4), 20); // DROPFILES.pFiles
    BinaryPrimitives.WriteUInt32LittleEndian(result.AsSpan(16, 4), 1); // DROPFILES.fWide
    names.CopyTo(result, 20);
    return result;
  }

  internal static void Copy(string path)
  {
    var bytes = FileList(path);
    if (!File.Exists(path) || !new[] { ".webm", ".mp4", ".mov", ".m4v" }.Contains(Path.GetExtension(path).ToLowerInvariant()))
      throw new ArgumentException("录屏文件不存在或格式无效");

    // EmptyClipboard requires a real owner window for SetClipboardData to work.
    // This zero-sized window is never shown or activated.
    var owner = CreateWindowExW(0, "STATIC", "EasyShot Clipboard", 0x80000000, 0, 0, 0, 0,
      IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
    if (owner == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "无法创建剪贴板所有者");
    var opened = false;
    try
    {
      for (var attempt = 0; attempt < 20; attempt++)
      {
        if (OpenClipboard(owner)) { opened = true; break; }
        Thread.Sleep(50);
      }
      if (!opened) throw new Win32Exception(Marshal.GetLastWin32Error(), "剪贴板正被其他应用占用，请重试");
      // Allocate before clearing the user's clipboard.
      var memory = Allocate(bytes);
      try
      {
        if (!EmptyClipboard()) throw new Win32Exception(Marshal.GetLastWin32Error(), "无法清空剪贴板");
        if (SetClipboardData(DropFiles, memory) == IntPtr.Zero)
          throw new Win32Exception(Marshal.GetLastWin32Error(), "无法将录屏文件复制到剪贴板");
        memory = IntPtr.Zero; // The system owns the allocation after success.
      }
      finally { if (memory != IntPtr.Zero) GlobalFree(memory); }
    }
    finally
    {
      if (opened) CloseClipboard();
      DestroyWindow(owner);
    }
  }

  private static IntPtr Allocate(byte[] bytes)
  {
    var memory = GlobalAlloc(2, (UIntPtr)bytes.Length); // GMEM_MOVEABLE
    if (memory == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
    var pointer = GlobalLock(memory);
    if (pointer == IntPtr.Zero) { GlobalFree(memory); throw new Win32Exception(Marshal.GetLastWin32Error()); }
    try { Marshal.Copy(bytes, 0, pointer, bytes.Length); }
    finally { GlobalUnlock(memory); }
    return memory;
  }

  internal static void SelfTest()
  {
    const string path = @"C:\EasyShot 测试\录屏.webm";
    var bytes = FileList(path);
    if (BinaryPrimitives.ReadUInt32LittleEndian(bytes.AsSpan(0, 4)) != 20
      || BinaryPrimitives.ReadUInt32LittleEndian(bytes.AsSpan(16, 4)) != 1
      || Encoding.Unicode.GetString(bytes, 20, bytes.Length - 20) != path + "\0\0")
      throw new InvalidOperationException("文件剪贴板格式自检失败");
    Protocol.Emit(new { valid = true, unicode = true, doubleNull = true });
  }

  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern IntPtr CreateWindowExW(uint exStyle, string className, string title, uint style,
    int x, int y, int width, int height, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr parameter);
  [DllImport("user32.dll")] private static extern bool DestroyWindow(IntPtr window);
  [DllImport("user32.dll", SetLastError = true)] private static extern bool OpenClipboard(IntPtr owner);
  [DllImport("user32.dll", SetLastError = true)] private static extern bool EmptyClipboard();
  [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr SetClipboardData(uint format, IntPtr memory);
  [DllImport("user32.dll")] private static extern bool CloseClipboard();
  [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr GlobalAlloc(uint flags, UIntPtr bytes);
  [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr GlobalLock(IntPtr memory);
  [DllImport("kernel32.dll")] private static extern bool GlobalUnlock(IntPtr memory);
  [DllImport("kernel32.dll")] private static extern IntPtr GlobalFree(IntPtr memory);
}
