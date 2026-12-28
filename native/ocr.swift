import Foundation
import Vision
import AppKit

func fail(_ message: String) -> Never {
    let output: [String: Any] = ["type": "error", "message": message]
    if let data = try? JSONSerialization.data(withJSONObject: output, options: [.sortedKeys]) {
        FileHandle.standardOutput.write(data)
        FileHandle.standardOutput.write(Data([10]))
    }
    exit(1)
}

func emit(_ value: [String: Any]) {
    do {
        let data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
        FileHandle.standardOutput.write(data)
        FileHandle.standardOutput.write(Data([10]))
    } catch {
        fail("无法编码识别结果：\(error.localizedDescription)")
    }
}

let languageMap: [String: String] = [
    "eng": "en-US", "chi_sim": "zh-Hans", "chi_tra": "zh-Hant",
    "jpn": "ja-JP", "kor": "ko-KR",
    "fra": "fr-FR", "deu": "de-DE", "spa": "es-ES", "por": "pt-BR", "ita": "it-IT",
    "rus": "ru-RU", "ukr": "uk-UA", "ara": "ar-SA", "tha": "th-TH", "vie": "vi-VN"
]

guard CommandLine.arguments.count >= 2 else { fail("用法：easyshot-ocr <languages> [layout]") }
let langIds = CommandLine.arguments[1].split(separator: ",").map(String.init)
let layout = CommandLine.arguments.count >= 3 && CommandLine.arguments[2] == "layout"
let visionLanguages = langIds.compactMap { languageMap[$0] }
guard !visionLanguages.isEmpty else { fail("未找到有效的识别语言") }

let imageData = FileHandle.standardInput.readDataToEndOfFile()
guard !imageData.isEmpty else { fail("未收到图片数据") }
guard let nsImage = NSImage(data: imageData) else { fail("无法解析图片数据") }
var proposedRect = NSRect(x: 0, y: 0, width: nsImage.size.width, height: nsImage.size.height)
guard let cgImage = nsImage.cgImage(forProposedRect: &proposedRect, context: nil, hints: nil) else {
    fail("无法获取图片位图数据")
}

emit(["type": "progress", "status": "loading"])

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = visionLanguages
request.usesLanguageCorrection = true
// Let Vision pick the dominant language from the specified list rather than defaulting to the first
if #available(macOS 12.0, *) { request.automaticallyDetectsLanguage = true }

let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
do {
    try handler.perform([request])
} catch {
    fail("文字识别引擎失败：\(error.localizedDescription)")
}

guard let observations = request.results else {
    fail("文字识别引擎未返回结果")
}

// Sort top-to-bottom, then left-to-right (Vision uses bottom-left origin so higher maxY = higher on screen)
let sorted = observations.sorted {
    let yDiff = $0.boundingBox.maxY - $1.boundingBox.maxY
    return abs(yDiff) > 0.01 ? yDiff > 0 : $0.boundingBox.minX < $1.boundingBox.minX
}

var textLines: [String] = []
var lineData: [[String: Any]] = []
var totalConfidence: Double = 0
var count = 0
let imgW = Double(cgImage.width)
let imgH = Double(cgImage.height)

for observation in sorted {
    guard let candidate = observation.topCandidates(1).first else { continue }
    let conf = Double(candidate.confidence)
    textLines.append(candidate.string)
    totalConfidence += conf
    count += 1
    if layout {
        // Vision bounding box: origin bottom-left, normalized — convert to top-left pixel coords
        let box = observation.boundingBox
        lineData.append([
            "x": box.minX * imgW,
            "y": (1.0 - box.maxY) * imgH,
            "width": box.width * imgW,
            "height": box.height * imgH,
            "confidence": conf * 100.0,
            "angle": 0.0
        ])
    }
}

let avgConfidence = count > 0 ? (totalConfidence / Double(count)) * 100.0 : 0.0
let text = textLines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
var result: [String: Any] = ["confidence": avgConfidence, "text": text, "type": "result"]
if layout { result["lines"] = lineData }
emit(result)
