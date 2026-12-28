import AppKit
@preconcurrency import ScreenCaptureKit
import CoreImage
import CoreMedia

// A warm ScreenCaptureKit stream that hands out the newest frame of one region on demand.
//
// This exists because the per-frame window capture it replaces cost 2-3 seconds on macOS: asking
// Chromium for one window thumbnail makes it render every window on the desktop first. A stream is
// paid for once, at start, and afterwards a frame is a copy of pixels that are already on screen, so
// the caller's sampling rate is limited by its own work rather than by the capture path.
//
// The stream captures the whole display and the region is cropped here, in Core Image. Narrowing the
// stream with `sourceRect` would look cheaper, but that rectangle lives in the display's own point
// space while the caller's rectangle comes from Quartz global points, and the two only coincide on a
// single unscaled display. Cropping after capture is exact on every display, including a scaled
// Retina one, and only the crop travels over the pipe.
//
// The crop can be changed while the stream runs (`recrop`). The stream does not have to restart when
// the user finishes framing the region, which used to cost another permission round trip and another
// stream start in the middle of the flow.
//
// Cropping and rendering happen inside the sample handler, never later. ScreenCaptureKit hands out
// buffers from a pool only slightly deeper than `queueDepth`, so holding one to render on demand
// starves the pool and the stream silently stops delivering after a couple of frames: every later
// request then re-sends the same stale picture, which looks exactly like a page that refuses to
// scroll. Keeping only our own bytes costs one render per delivered frame and keeps the pool flowing.
//
// The same handler also publishes a small downscaled JPEG whenever the picture changed. That stream
// is what the floating preview shows while the caller is still aligning frames: a preview built from
// the stitched image only moves when a frame is accepted, so a page that scrolls faster than the
// matcher can follow would look frozen even though the capture is fine.
//
// Protocol, all on stdout:
//   ready <displayWidth> <displayHeight>\n
//   live <width> <height> <bytes> <sequence>\n      follow by JPEG bytes (unsolicited, on change)
//   frame <width> <height> <bytes> <sequence>\n     follow by raw RGBA pixels
//   png <width> <height> <bytes> <sequence>\n       follow by PNG bytes
//   recropped <width> <height> <sequence>\n         answers a `recrop` with the new output size
// `sequence` increases with every frame the stream delivered, so a caller can tell a frozen capture
// from a page that simply did not move.
// stderr carries a human-readable reason and the process exits non-zero on failure.
// stdin accepts "frame", "png", "recrop <x> <y> <w> <h> <width> <height>" and "stop".

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data(message.utf8)); exit(1)
}

func writeAll(_ base: UnsafeRawPointer, _ count: Int) {
    var offset = 0
    while offset < count {
        let written = write(1, base + offset, count - offset)
        if written > 0 { offset += written; continue }
        if written < 0 && errno == EINTR { continue }
        fail("滚动取帧传输失败：管道已关闭")
    }
}

func writeAll(_ message: String) {
    message.withCString { writeAll($0, strlen($0)) }
}

/// Serialises every stdout write. `send` waits for its payload (a raw frame can be tens of megabytes)
/// while `publish` is fire-and-forget and keeps only the newest small message, so a live preview never
/// queues behind a burst of full frames and the two kinds can never interleave inside one payload.
final class OutputWriter {
    private let queue = DispatchQueue(label: "easyshot.scroll.frames.write")
    private let lock = NSLock()
    private var pending: Data?
    private var scheduled = false

    func publish(_ message: Data) {
        lock.lock()
        pending = message
        let start = !scheduled
        scheduled = true
        lock.unlock()
        if start { queue.async { self.drain() } }
    }

    private func drain() {
        while true {
            lock.lock()
            guard let message = pending else { scheduled = false; lock.unlock(); return }
            pending = nil
            lock.unlock()
            message.withUnsafeBytes { raw in
                if let base = raw.baseAddress { writeAll(base, raw.count) }
            }
        }
    }

    func send(header: String, payload: UnsafeRawPointer?, count: Int) {
        queue.sync {
            writeAll(header)
            if let payload, count > 0 { writeAll(payload, count) }
        }
    }
}

/// The crop plus the size it is rendered at. Replaced as a unit so a sample handler either sees the
/// old region and size or the new one, never a rectangle paired with the previous output size.
struct Geometry {
    var rect: CGRect
    var displayBounds: CGRect
    var outputWidth: Int
    var outputHeight: Int
    var generation: Int
    var pixelBytes: Int { outputWidth * outputHeight * 4 }
    var rowBytes: Int { outputWidth * 4 }
    var bounds: CGRect { CGRect(x: 0, y: 0, width: outputWidth, height: outputHeight) }
}

/// Cuts the requested region out of a full-display frame and brings it to the exact output size.
/// `rect` and `displayBounds` are Quartz global points (origin top-left, y down); a CIImage's origin
/// is bottom-left, so the vertical offset is flipped exactly once, here.
func crop(_ buffer: CVPixelBuffer, geometry: Geometry) -> CIImage? {
    let image = CIImage(cvPixelBuffer: buffer)
    let extent = image.extent
    let display = geometry.displayBounds
    guard extent.width > 0, extent.height > 0, display.width > 0, display.height > 0 else { return nil }
    let scaleX = extent.width / display.width, scaleY = extent.height / display.height
    let left = ((geometry.rect.minX - display.minX) * scaleX).rounded()
    let top = ((geometry.rect.minY - display.minY) * scaleY).rounded()
    let width = min((geometry.rect.width * scaleX).rounded(), extent.width - left)
    let height = min((geometry.rect.height * scaleY).rounded(), extent.height - top)
    guard left >= 0, top >= 0, width >= 1, height >= 1 else { return nil }
    let bottom = extent.height - (top + height)
    let transform = CGAffineTransform(translationX: -left, y: -bottom)
        .scaledBy(x: CGFloat(geometry.outputWidth) / width, y: CGFloat(geometry.outputHeight) / height)
    return image.transformed(by: transform)
}

/// Owns the newest rendered frame as plain bytes: two buffers so a render never waits for a reader,
/// and a sequence number so a stale capture is visible in the log instead of looking like a still page.
final class Frames: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private let context: CIContext
    private let colorSpace: CGColorSpace
    private let output: OutputWriter
    private var geometry: Geometry
    private var front: UnsafeMutableRawPointer
    private var back: UnsafeMutableRawPointer
    private var sequence = 0
    // A recrop discards the pixels in both buffers, so a reader has to wait for a frame the stream
    // rendered *after* the new region was installed rather than accepting the zeroed buffer.
    private var floorSequence = 0
    private var liveEnabled = false
    private var liveAt: TimeInterval = 0
    private var liveFingerprint: UInt64 = 0

    private static let minimumLiveInterval: TimeInterval = 0.08
    // Matches the floating panel's largest size; a smaller preview would be upscaled and look soft.
    private static let liveWidth = 320
    private static let liveHeight = 520

    init(context: CIContext, colorSpace: CGColorSpace, geometry: Geometry, output: OutputWriter) {
        self.context = context
        self.colorSpace = colorSpace
        self.geometry = geometry
        self.output = output
        front = UnsafeMutableRawPointer.allocate(byteCount: geometry.pixelBytes, alignment: 64)
        back = UnsafeMutableRawPointer.allocate(byteCount: geometry.pixelBytes, alignment: 64)
        super.init()
    }

    deinit { front.deallocate(); back.deallocate() }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        fail("滚动取帧已中断：\(error.localizedDescription)")
    }

    func setLiveEnabled() {
        lock.lock(); liveEnabled = true; lock.unlock()
    }

    func current() -> (Geometry, Int) {
        lock.lock(); defer { lock.unlock() }
        return (geometry, sequence)
    }

    func recrop(_ next: Geometry) {
        lock.lock()
        if next.pixelBytes != geometry.pixelBytes {
            front.deallocate(); back.deallocate()
            front = UnsafeMutableRawPointer.allocate(byteCount: next.pixelBytes, alignment: 64)
            back = UnsafeMutableRawPointer.allocate(byteCount: next.pixelBytes, alignment: 64)
        }
        geometry = next
        floorSequence = sequence
        // The first frame of the new region has to reach the preview even if it looks like the old one.
        liveFingerprint = 0
        lock.unlock()
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        autoreleasepool {
            guard type == .screen, sampleBuffer.isValid,
                  let buffer = sampleBuffer.imageBuffer,
                  let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
                  let status = attachments.first?[.status] as? Int,
                  status == SCFrameStatus.complete.rawValue else { return }
            lock.lock()
            guard let image = crop(buffer, geometry: geometry) else { lock.unlock(); return }
            let current = geometry
            // Rendering here is what lets the pool buffer go the moment this handler returns.
            context.render(image, toBitmap: back, rowBytes: current.rowBytes, bounds: current.bounds,
                           format: .RGBA8, colorSpace: colorSpace)
            swap(&front, &back)
            sequence += 1
            let delivered = sequence
            let now = ProcessInfo.processInfo.systemUptime
            var publish = liveEnabled && now - liveAt >= Self.minimumLiveInterval
            if publish {
                let fingerprint = hash(front, geometry: current)
                if fingerprint == liveFingerprint { publish = false }
                else { liveFingerprint = fingerprint; liveAt = now }
            }
            lock.unlock()
            guard publish else { return }
            guard let jpeg = liveJPEG(image, geometry: current) else { return }
            var message = Data("live \(jpeg.0) \(jpeg.1) \(jpeg.2.count) \(delivered)\n".utf8)
            message.append(jpeg.2)
            output.publish(message)
        }
    }

    /// Copies the newest frame into `target` and reports its sequence number and geometry. `nil` when
    /// the stream has not produced a frame after the last recrop before the timeout. The copy happens
    /// under the lock so the pipe write, which can take a while on a large region, never blocks the
    /// next render.
    func copy(into target: UnsafeMutableRawPointer, timeout: TimeInterval) -> (sequence: Int, geometry: Geometry)? {
        let deadline = ProcessInfo.processInfo.systemUptime + timeout
        while true {
            lock.lock()
            if sequence > floorSequence {
                target.copyMemory(from: front, byteCount: geometry.pixelBytes)
                let value = (sequence, geometry)
                lock.unlock()
                return value
            }
            lock.unlock()
            if ProcessInfo.processInfo.systemUptime >= deadline { return nil }
            usleep(3_000)
        }
    }

    /// Cheap sample of the rendered picture. Only used to decide whether a live preview is worth
    /// encoding; a real difference of any size shows up in a 24x24 grid of a text viewport.
    private func hash(_ base: UnsafeRawPointer, geometry: Geometry) -> UInt64 {
        let bytes = base.assumingMemoryBound(to: UInt8.self)
        var value: UInt64 = 1469598103934665603
        for row in 0..<24 {
            let y = min(geometry.outputHeight - 1, row * geometry.outputHeight / 24)
            for column in 0..<24 {
                let x = min(geometry.outputWidth - 1, column * geometry.outputWidth / 24)
                let at = y * geometry.rowBytes + x * 4
                value = (value ^ UInt64(bytes[at])) &* 1099511628211
                value = (value ^ UInt64(bytes[at + 1])) &* 1099511628211
                value = (value ^ UInt64(bytes[at + 2])) &* 1099511628211
            }
        }
        return value
    }

    /// Downscaled JPEG of the cropped image, sized to fit the floating preview. A tiny bitmap on the
    /// pipe costs a fraction of a full frame and decodes in the renderer without another IPC trip.
    private func liveJPEG(_ image: CIImage, geometry: Geometry) -> (Int, Int, Data)? {
        let scale = min(1, Double(Self.liveWidth) / Double(geometry.outputWidth),
                        Double(Self.liveHeight) / Double(geometry.outputHeight))
        let width = max(1, Int((Double(geometry.outputWidth) * scale).rounded()))
        let height = max(1, Int((Double(geometry.outputHeight) * scale).rounded()))
        let scaled = image.transformed(by: CGAffineTransform(scaleX: CGFloat(width) / CGFloat(geometry.outputWidth),
                                                             y: CGFloat(height) / CGFloat(geometry.outputHeight)))
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        context.render(scaled, toBitmap: &pixels, rowBytes: width * 4,
                       bounds: CGRect(x: 0, y: 0, width: width, height: height),
                       format: .RGBA8, colorSpace: colorSpace)
        guard let provider = CGDataProvider(data: Data(pixels) as CFData),
              let cgImage = CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32,
                                    bytesPerRow: width * 4, space: colorSpace,
                                    bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue
                                        | CGBitmapInfo.byteOrder32Big.rawValue),
                                    provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
        else { return nil }
        let bitmap = NSBitmapImageRep(cgImage: cgImage)
        guard let data = bitmap.representation(using: .jpeg, properties: [.compressionFactor: 0.55]) else { return nil }
        return (width, height, data)
    }
}

func outputSize(_ width: String, _ height: String) -> (Int, Int)? {
    guard let outputWidth = Int(width), let outputHeight = Int(height),
          (16...8192).contains(outputWidth), (16...8192).contains(outputHeight),
          outputWidth * outputHeight <= 40_000_000 else { return nil }
    return (outputWidth, outputHeight)
}

guard CommandLine.arguments.count == 8,
      let displayID = UInt32(CommandLine.arguments[1]),
      let originX = Double(CommandLine.arguments[2]),
      let originY = Double(CommandLine.arguments[3]),
      let rectWidth = Double(CommandLine.arguments[4]),
      let rectHeight = Double(CommandLine.arguments[5]),
      let size = outputSize(CommandLine.arguments[6], CommandLine.arguments[7]),
      rectWidth >= 16, rectHeight >= 16
else { fail("无效的滚动取帧参数") }

guard CGPreflightScreenCaptureAccess() else { fail("需要屏幕录制权限，请在系统设置中授权 EasyShot 后重启应用") }

let owner = getppid()
let displayBounds = CGDisplayBounds(displayID)
let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!
let renderQueue = DispatchQueue(label: "easyshot.scroll.frames.render", qos: .userInteractive)
let context = CIContext(options: [.cacheIntermediates: false])
let output = OutputWriter()

func geometry(_ x: Double, _ y: Double, _ width: Double, _ height: Double, _ outputWidth: Int, _ outputHeight: Int, generation: Int) -> Geometry? {
    guard width >= 16, height >= 16, x.isFinite, y.isFinite else { return nil }
    return Geometry(rect: CGRect(x: x, y: y, width: width, height: height), displayBounds: displayBounds,
                    outputWidth: outputWidth, outputHeight: outputHeight, generation: generation)
}

let initial = geometry(originX, originY, rectWidth, rectHeight, size.0, size.1, generation: 0)!
let frames = Frames(context: context, colorSpace: colorSpace, geometry: initial, output: output)

var sendPointer = UnsafeMutableRawPointer.allocate(byteCount: max(initial.pixelBytes, 1), alignment: 64)
var sendCapacity = initial.pixelBytes

func ensureSend(_ count: Int) {
    guard count > sendCapacity else { return }
    sendPointer.deallocate()
    sendPointer = UnsafeMutableRawPointer.allocate(byteCount: count, alignment: 64)
    sendCapacity = count
}

/// Answers `frame`: waits up to `timeout` for a frame newer than `after`. `same` keeps a page that is
/// not moving from sending tens of megabytes down the pipe every sampling tick.
@Sendable func emitFrame() {
    // A recrop runs on this same queue, so this size is still current when `copy` takes the lock.
    ensureSend(frames.current().0.pixelBytes)
    guard let (sequence, current) = frames.copy(into: sendPointer, timeout: 5) else {
        fail("滚动取帧没有收到画面，请检查屏幕录制权限")
    }
    let header = "frame \(current.outputWidth) \(current.outputHeight) \(current.pixelBytes) \(sequence)\n"
    output.send(header: header, payload: UnsafeRawPointer(sendPointer), count: current.pixelBytes)
}

/// PNG is the one-off path: the selection overlay and the session's first image need a real bitmap,
/// and a single encode is still an order of magnitude cheaper than a fresh window capture.
@Sendable func emitPNG() {
    ensureSend(frames.current().0.pixelBytes)
    guard let (sequence, current) = frames.copy(into: sendPointer, timeout: 5) else {
        fail("滚动取帧没有收到画面，请检查屏幕录制权限")
    }
    guard let provider = CGDataProvider(data: Data(bytes: sendPointer, count: current.pixelBytes) as CFData),
          let image = CGImage(width: current.outputWidth, height: current.outputHeight, bitsPerComponent: 8, bitsPerPixel: 32,
                              bytesPerRow: current.rowBytes, space: colorSpace,
                              bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue
                                  | CGBitmapInfo.byteOrder32Big.rawValue),
                              provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent),
          let data = context.pngRepresentation(of: CIImage(cgImage: image), format: .RGBA8, colorSpace: colorSpace, options: [:])
    else { fail("滚动取帧编码失败") }
    let header = "png \(current.outputWidth) \(current.outputHeight) \(data.count) \(sequence)\n"
    // Header and payload go through the writer together, or a live preview could land between them.
    data.withUnsafeBytes { raw in
        output.send(header: header, payload: raw.baseAddress, count: raw.count)
    }
}

Task { @MainActor in
    do {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        guard let display = content.displays.first(where: { $0.displayID == displayID }) else { fail("滚动取帧的显示器已断开") }
        // Our own floating monitor and any overlay must never end up inside the captured region: a
        // display stream reads the composited desktop, unlike the per-window capture it replaces.
        let excluded = content.applications.filter { $0.processID == owner || $0.processID == getpid() }
        guard excluded.contains(where: { $0.processID == owner }) else { fail("无法排除 EasyShot 自身的窗口，滚动取帧未启动") }
        let filter = SCContentFilter(display: display, excludingApplications: excluded, exceptingWindows: [])
        let config = SCStreamConfiguration()
        // In a scaled HiDPI mode `CGDisplayPixelsWide` answers with the *point* size (1512 on a 14"
        // panel that really has 3024), so capturing at that size leaves Core Image upscaling every
        // frame and the matcher reading softened text. The mode's pixel size is the real resolution;
        // the crop adapts to whatever actually arrives because it derives its scale from the extent.
        let mode = CGDisplayCopyDisplayMode(displayID)
        let pixelWidth = mode?.pixelWidth ?? 0
        let pixelHeight = mode?.pixelHeight ?? 0
        config.width = pixelWidth > 0 ? pixelWidth : CGDisplayPixelsWide(displayID)
        config.height = pixelHeight > 0 ? pixelHeight : CGDisplayPixelsHigh(displayID)
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.showsCursor = false
        config.queueDepth = 2
        // Fifteen frames a second: every delivered frame is rendered into our own buffer, and the
        // capture loop only samples about ten times a second, so 30fps would double the rendering
        // for frames nobody reads. The live preview has its own rate cap.
        config.minimumFrameInterval = CMTime(value: 1, timescale: 15)
        if #available(macOS 14.2, *) { config.captureResolution = .best }
        let stream = SCStream(filter: filter, configuration: config, delegate: frames)
        try stream.addStreamOutput(frames, type: .screen, sampleHandlerQueue: DispatchQueue(label: "easyshot.scroll.frames"))
        try await stream.startCapture()
        output.send(header: "ready \(config.width) \(config.height)\n", payload: nil, count: 0)
        // Only now may a live frame follow `ready`; the renderer rejects anything it cannot parse.
        frames.setLiveEnabled()
        // A frame is only written when one is asked for, so an idle session costs nothing beyond the
        // stream and the small preview.
        renderQueue.async {
            var generation = 0
            while let line = readLine() {
                let parts = line.split(separator: " ").map(String.init)
                if line == "frame" { emitFrame() }
                else if line == "png" { emitPNG() }
                else if parts.first == "recrop" {
                    guard parts.count == 8, let x = Double(parts[1]), let y = Double(parts[2]),
                          let width = Double(parts[3]), let height = Double(parts[4]),
                          let size = outputSize(parts[5], parts[6]),
                          let next = geometry(x, y, width, height, size.0, size.1, generation: generation + 1)
                    else { fail("无效的滚动取帧区域") }
                    generation += 1
                    ensureSend(next.pixelBytes)
                    frames.recrop(next)
                    let current = frames.current().1
                    output.send(header: "recropped \(next.outputWidth) \(next.outputHeight) \(current)\n", payload: nil, count: 0)
                } else if line == "stop" {
                    Task { @MainActor in
                        do { try await stream.stopCapture(); exit(0) }
                        catch { fail("停止滚动取帧失败：\(error.localizedDescription)") }
                    }
                    return
                } else { fail("无效的滚动取帧控制指令") }
            }
            exit(0)
        }
        Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in if getppid() != owner { exit(0) } }
    } catch { fail("滚动取帧启动失败：\(error.localizedDescription)") }
}

RunLoop.main.run()
