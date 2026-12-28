import AppKit
@preconcurrency import ScreenCaptureKit
import CoreImage
import CoreMedia

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data(message.utf8)); exit(1)
}

// Only the demand flag crosses queues; encoding stays on the serial output queue.
final class Frames: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var requested = true
    private let context = CIContext(options: [.cacheIntermediates: false])
    func request() { lock.lock(); requested = true; lock.unlock() }
    func stream(_ stream: SCStream, didStopWithError error: Error) { fail("屏幕录制采集失败：\(error.localizedDescription)") }
    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sampleBuffer.isValid,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let status = attachments.first?[.status] as? Int, status == SCFrameStatus.complete.rawValue,
              let buffer = sampleBuffer.imageBuffer else { return }
        lock.lock()
        let send = requested; requested = false
        lock.unlock()
        guard send else { return }
        let image = CIImage(cvPixelBuffer: buffer)
        guard let data = context.jpegRepresentation(of: image, colorSpace: CGColorSpace(name: CGColorSpace.sRGB)!,
                                                   options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.92]),
              data.count >= 4, data.count <= 8 * 1024 * 1024 else { fail("屏幕帧编码失败或超过安全上限") }
        var size = UInt32(data.count).bigEndian
        do {
            try FileHandle.standardOutput.write(contentsOf: withUnsafeBytes(of: &size) { Data($0) })
            try FileHandle.standardOutput.write(contentsOf: data)
        } catch { fail("屏幕帧传输失败：\(error.localizedDescription)") }
    }
}

if #available(macOS 13.0, *) {
    guard (CommandLine.arguments.count == 3 || (CommandLine.arguments.count == 4 && CommandLine.arguments[3] == "hidden")), let displayID = UInt32(CommandLine.arguments[1]),
          let fps = Int32(CommandLine.arguments[2]), [15, 30, 60].contains(fps) else { fail("无效的屏幕预览参数") }
    guard CGPreflightScreenCaptureAccess() else { fail("需要屏幕录制权限，请在系统设置中授权 EasyShot 后重启应用") }
    let owner = getppid()
    Task { @MainActor in
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
            guard let display = content.displays.first(where: { $0.displayID == displayID }) else { fail("录制显示器已断开") }
            let excluded = content.applications.filter { $0.processID == owner || $0.processID == getpid() }
            guard excluded.contains(where: { $0.processID == owner }) else { fail("无法排除 EasyShot 窗口，录制预览未启动") }
            let filter = SCContentFilter(display: display, excludingApplications: excluded, exceptingWindows: [])
            let config = SCStreamConfiguration()
            let mode = CGDisplayCopyDisplayMode(displayID)
            config.width = mode?.pixelWidth ?? display.width
            config.height = mode?.pixelHeight ?? display.height
            guard config.width <= 8192, config.height <= 8192, config.width * config.height <= 16_000_000 else { fail("屏幕预览超过 1600 万像素，请降低显示器分辨率") }
            config.minimumFrameInterval = CMTime(value: 1, timescale: fps)
            config.queueDepth = 3; config.showsCursor = CommandLine.arguments.count == 3
            config.pixelFormat = kCVPixelFormatType_32BGRA
            let frames = Frames()
            let stream = SCStream(filter: filter, configuration: config, delegate: frames)
            try stream.addStreamOutput(frames, type: .screen, sampleHandlerQueue: DispatchQueue(label: "easyshot.recording.frames"))
            try await stream.startCapture()
            DispatchQueue.global().async {
                while let line = readLine() {
                    if line == "frame" { frames.request() }
                    else if line == "stop" {
                        Task { @MainActor in
                            do { try await stream.stopCapture(); exit(0) }
                            catch { fail("停止屏幕采集失败：\(error.localizedDescription)") }
                        }
                        return
                    }
                    else { fail("无效的屏幕采集控制指令") }
                }
                exit(0)
            }
            Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in if getppid() != owner { exit(0) } }
        } catch { fail("屏幕录制采集失败：\(error.localizedDescription)") }
    }
    RunLoop.main.run()
} else { fail("屏幕预览与安全悬浮窗需要 macOS 13 或更新版本") }
