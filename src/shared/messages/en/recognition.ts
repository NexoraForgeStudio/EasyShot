// English catalogue for the recognition surfaces: the result window that opens
// over a screenshot's text or QR code, and the barcode tools beside it.
export const recognition: Readonly<Record<string, string>> = {
  '文字识别结果': 'Recognised Text',
  '二维码识别结果': 'QR Code Result',
  '文字识别说明': 'About text recognition',
  '二维码识别说明': 'About QR code recognition',
  '识别数据已过期，请重新识别': 'This recognition job has expired. Recognize the image again.',

  '完全离线。只读取本次识别所用的图片像素，不读取已遮盖的原始像素；临时图片不写入截图历史，也不会替换当前编辑内容。可自动或手动复制结果。':
    'Completely offline. It reads only the pixels in the image you sent for recognition, and never the covered pixels underneath. The temporary image is not saved to screenshot history and does not replace what you are editing. Copy the result automatically or by hand.',
  '只读取本次识别所用的图片像素；临时图片不写入截图历史，也不会替换当前编辑内容。一次读取一个二维码，多码请先裁剪。内容仅显示和复制，不自动打开网址或执行操作。':
    'It reads only the pixels in the image you sent for recognition. The temporary image is not saved to screenshot history and does not replace what you are editing. One QR code at a time — crop first if there are several. The content is only shown and copied; no link is opened and nothing is executed.',

  '正在识别文字 {progress}%': 'Recognising text {progress}%',
  '正在本地识别二维码…': 'Recognising the QR code locally…',
  '取消识别': 'Cancel recognition',
  '取消二维码识别': 'Cancel QR code recognition',
  '已取消文字识别': 'Text recognition cancelled',
  '已取消二维码识别': 'QR code recognition cancelled',

  '未识别到文字。请检查图片清晰度，或裁剪到需要识别的区域。':
    'No text found. Check how sharp the image is, or crop to the area you need recognised.',
  '未识别到二维码。请裁剪到清晰的单个二维码，并保留四周空白后重试。':
    'No QR code found. Crop to one clear code, leave the white margin around it, and try again.',

  '关闭': 'Close',
  '关闭识别结果': 'Close the recognition result',
  '固定到编辑器窗口': 'Pin to the editor window',
  // The editor's unpin says more than the history panel's: `#editor` keeps both English labels alive
  // in the flat catalogue while zh-CN still prints the plain Unpin.
  '取消固定#editor': 'Unpin from the editor window',
  '识别文字#result': 'Recognised text',
  '二维码内容': 'QR code content',

  '已自动复制文字到剪贴板，请核对结果': 'Text was copied to the clipboard automatically — please check the result',
  '已自动复制二维码内容到剪贴板，请核对结果': 'QR code content was copied to the clipboard automatically — please check the result',
  '自动复制失败：{error}。可核对后手动复制。': 'Automatic copy failed: {error}. Check the result and copy it by hand.',
};
