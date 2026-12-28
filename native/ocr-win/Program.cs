// EasyShot Windows OCR — Windows.Media.Ocr (offline, built-in since Windows 10 1803)
// Protocol: read PNG bytes from stdin, write JSON lines to stdout.
//   progress: {"type":"progress","status":"loading"}
//   result:   {"type":"result","text":"...","confidence":90.0}
//             {"type":"result","text":"...","confidence":90.0,"lines":[{x,y,width,height,confidence,angle},...]}
//   error:    {"type":"error","message":"..."}

using System.Text;
using System.Text.Json;
using System.Diagnostics.CodeAnalysis;
using Windows.Globalization;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage.Streams;

Console.OutputEncoding = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false);
Console.SetError(new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false)) { AutoFlush = true });

static void Emit(object value) => Console.WriteLine(JsonSerializer.Serialize(value));
[DoesNotReturn]
static void Fail(string message) { Emit(new { type = "error", message }); Environment.Exit(1); }

var languageMap = new Dictionary<string, string>
{
    ["eng"] = "en-US",  ["chi_sim"] = "zh-Hans", ["chi_tra"] = "zh-Hant",
    ["jpn"] = "ja-JP",  ["kor"] = "ko-KR",
    ["fra"] = "fr-FR",  ["deu"] = "de-DE",  ["spa"] = "es-ES",
    ["por"] = "pt-BR",  ["ita"] = "it-IT",  ["rus"] = "ru-RU",
    ["ukr"] = "uk-UA",  ["ara"] = "ar-SA",  ["tha"] = "th-TH",  ["vie"] = "vi-VN"
};

var cliArgs = Environment.GetCommandLineArgs(); // [0]=exe, [1]=languages, [2?]="layout"
if (cliArgs.Length == 2 && cliArgs[1] == "--capabilities")
{
    // Read-only system OCR metadata. No image, screen, microphone or clipboard reads.
    Emit(new
    {
        engine = "windows-media-ocr",
        languages = languageMap.Where(entry => OcrEngine.IsLanguageSupported(new Language(entry.Value))).Select(entry => entry.Key).ToArray(),
        maxImageDimension = OcrEngine.MaxImageDimension,
    });
    return;
}
if (cliArgs.Length is not (2 or 3) || (cliArgs.Length == 3 && cliArgs[2] != "layout"))
    Fail("用法：easyshot-ocr <languages> [layout]");
var langIds = cliArgs[1].Split(',');
if (langIds.Length is < 1 or > 5 || langIds.Distinct().Count() != langIds.Length || langIds.Any(id => !languageMap.ContainsKey(id)))
    Fail("请选择 1 至 5 个不重复的有效识别语言");
var layout = cliArgs.Length == 3;

// Read PNG from stdin
byte[] imageBytes;
using (var ms = new MemoryStream())
{
    var input = Console.OpenStandardInput();
    var chunk = new byte[64 * 1024];
    int length;
    while ((length = await input.ReadAsync(chunk)) > 0)
    {
        if (ms.Length + length > 50 * 1024 * 1024) Fail("文字识别图片超过 50 MiB，请先裁剪或缩小图片");
        ms.Write(chunk, 0, length);
    }
    imageBytes = ms.ToArray();
}
if (imageBytes.Length == 0) Fail("未收到图片数据");

Emit(new { type = "progress", status = "loading" });

// Prioritize non-English so CJK engines handle mixed-language screenshots better
OcrEngine? engine = null;
foreach (var id in langIds.OrderBy(id => id == "eng" ? 1 : 0))
{
    if (!languageMap.TryGetValue(id, out var tag)) continue;
    var lang = new Language(tag);
    if (!OcrEngine.IsLanguageSupported(lang)) continue;
    engine = OcrEngine.TryCreateFromLanguage(lang);
    if (engine != null) break;
}
if (engine == null)
    Fail("所选文字识别语言未安装，请在 Windows 设置 → 时间和语言 → 语言中安装对应 OCR 语言包后重试");

// Decode PNG → SoftwareBitmap (Bgra8 is required by OcrEngine)
SoftwareBitmap bitmap;
try
{
    using var ras = new InMemoryRandomAccessStream();
    using (var writer = new DataWriter(ras.GetOutputStreamAt(0)))
    {
        writer.WriteBytes(imageBytes);
        await writer.StoreAsync();
    }
    ras.Seek(0);
    var decoder = await BitmapDecoder.CreateAsync(ras);
    if (decoder.PixelWidth == 0 || decoder.PixelHeight == 0 || decoder.PixelWidth > OcrEngine.MaxImageDimension || decoder.PixelHeight > OcrEngine.MaxImageDimension)
        Fail($"Windows 文字识别单边最多支持 {OcrEngine.MaxImageDimension} 像素，请先裁剪或缩小图片");
    bitmap = await decoder.GetSoftwareBitmapAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Ignore);
}
catch (Exception ex) { Fail($"无法解析图片数据：{ex.Message}"); return; }

// Run OCR
OcrResult ocrResult;
try   { using (bitmap) { ocrResult = await engine.RecognizeAsync(bitmap); } }
catch (Exception ex) { Fail($"文字识别引擎失败：{ex.Message}"); return; }

// Match the macOS line-oriented contract instead of flattening lines with spaces.
var text  = string.Join("\n", ocrResult.Lines.Select(line => line.Text)).Trim();
// Windows.Media.Ocr reports overall text rotation in degrees; clamp to valid range
var angle = ocrResult.TextAngle.HasValue ? Math.Clamp(ocrResult.TextAngle.Value, -90.0, 90.0) : 0.0;
// Windows.Media.Ocr does not expose per-word confidence; use a fixed estimate
const double wordConfidence = 90.0;

if (layout)
{
    var lines = ocrResult.Lines
        .Where(l => l.Words.Any())
        .Select(l => new
        {
            x          = (double)l.Words.Min(w => w.BoundingRect.X),
            y          = (double)l.Words.Min(w => w.BoundingRect.Y),
            width      = (double)l.Words.Max(w => w.BoundingRect.X + w.BoundingRect.Width)
                       - (double)l.Words.Min(w => w.BoundingRect.X),
            height     = (double)l.Words.Max(w => w.BoundingRect.Y + w.BoundingRect.Height)
                       - (double)l.Words.Min(w => w.BoundingRect.Y),
            confidence = wordConfidence,
            angle
        })
        .ToList();
    Emit(new { type = "result", text, confidence = wordConfidence, lines });
}
else
{
    Emit(new { type = "result", text, confidence = wordConfidence });
}
