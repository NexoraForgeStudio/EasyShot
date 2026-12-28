import AppKit
import QuartzCore
import Darwin

let maxLifetime: TimeInterval = 10
let desktopLevel = CGWindowLevelForKey(.desktopIconWindow) + 1

func imageRect(_ image: NSSize, _ canvas: NSSize, _ scaling: NSImageScaling, _ clipping: Bool) -> NSRect {
    var width = image.width, height = image.height
    if scaling == .scaleAxesIndependently {
        width = canvas.width; height = canvas.height
    } else if scaling != .scaleNone {
        let ratio = clipping ? max(canvas.width / width, canvas.height / height) : min(canvas.width / width, canvas.height / height)
        let scale = scaling == .scaleProportionallyDown ? min(1, ratio) : ratio
        width *= scale; height *= scale
    }
    return NSRect(x: (canvas.width - width) / 2, y: (canvas.height - height) / 2, width: width, height: height)
}

func emit(_ value: [String: Any]) {
    do {
        let data = try JSONSerialization.data(withJSONObject: value)
        FileHandle.standardOutput.write(data)
        FileHandle.standardOutput.write(Data([10]))
    } catch {
        FileHandle.standardError.write(Data("Cannot encode desktop-mask status\n".utf8))
        exit(1)
    }
}

if CommandLine.arguments == [CommandLine.arguments[0], "--self-test"] {
    let fill = imageRect(NSSize(width: 200, height: 100), NSSize(width: 100, height: 100), .scaleProportionallyUpOrDown, true)
    let fit = imageRect(NSSize(width: 200, height: 100), NSSize(width: 100, height: 100), .scaleProportionallyUpOrDown, false)
    func value(_ rect: NSRect) -> [String: CGFloat] {
        ["x": rect.origin.x, "y": rect.origin.y, "width": rect.width, "height": rect.height]
    }
    emit(["aboveDesktopIcons": desktopLevel > CGWindowLevelForKey(.desktopIconWindow),
          "belowNormalWindows": desktopLevel < CGWindowLevelForKey(.normalWindow),
          "maxLifetimeSeconds": maxLifetime, "fill": value(fill), "fit": value(fit)])
    exit(0)
}
guard CommandLine.arguments == [CommandLine.arguments[0], "--mask-desktop"] else {
    emit(["type": "error", "error": "无效的桌面遮蔽模式"]); exit(1)
}

final class WallpaperView: NSView {
    let wallpaper: NSImage
    let scaling: NSImageScaling
    let clipping: Bool
    let color: NSColor
    init(frame: NSRect, image: NSImage, scaling: NSImageScaling, clipping: Bool, color: NSColor) {
        self.wallpaper = image; self.scaling = scaling; self.clipping = clipping; self.color = color
        super.init(frame: frame)
    }
    required init?(coder: NSCoder) { nil }
    override func draw(_ dirtyRect: NSRect) {
        color.setFill(); bounds.fill()
        NSGraphicsContext.current?.imageInterpolation = .high
        wallpaper.draw(in: imageRect(wallpaper.size, bounds.size, scaling, clipping), from: .zero,
                       operation: .sourceOver, fraction: 1, respectFlipped: false, hints: nil)
    }
}
final class DesktopWindow: NSWindow {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

let application = NSApplication.shared
application.setActivationPolicy(.accessory)
var windows: [NSWindow] = []
var finished = false
func finish(_ error: String? = nil) -> Never {
    if let error = error { emit(["type": "error", "error": error]) }
    finished = true
    exit(error == nil ? 0 : 1)
}

let screens = NSScreen.screens
guard !screens.isEmpty && screens.count <= 16 else { finish("无法取得有效显示器，桌面图标未遮蔽") }
var totalPixels: CGFloat = 0
for screen in screens {
    guard let url = NSWorkspace.shared.desktopImageURL(for: screen), url.isFileURL,
          let image = NSImage(contentsOf: url), image.isValid,
          let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
        finish("当前壁纸无法读取为静态图像，请关闭隐藏桌面图标后重试")
    }
    totalPixels += CGFloat(cg.width) * CGFloat(cg.height)
    guard totalPixels <= 160_000_000 else { finish("壁纸图像总计超过 1.6 亿像素，请关闭隐藏桌面图标后重试") }
    let options = NSWorkspace.shared.desktopImageOptions(for: screen) ?? [:]
    var scaling: NSImageScaling = .scaleProportionallyUpOrDown
    if let raw = options[.imageScaling] {
        guard let number = raw as? NSNumber, let value = NSImageScaling(rawValue: number.uintValue) else {
            finish("当前壁纸缩放模式不受支持")
        }
        scaling = value
    }
    let window = DesktopWindow(contentRect: screen.frame, styleMask: .borderless, backing: .buffered, defer: false)
    window.level = NSWindow.Level(rawValue: Int(desktopLevel))
    window.hasShadow = false; window.isOpaque = true; window.hidesOnDeactivate = false
    window.ignoresMouseEvents = false
    window.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
    window.isExcludedFromWindowsMenu = true
    window.contentView = WallpaperView(frame: NSRect(origin: .zero, size: screen.frame.size), image: image, scaling: scaling,
                                       clipping: options[.allowClipping] as? Bool ?? true,
                                       color: options[.fillColor] as? NSColor ?? .black)
    windows.append(window)
}
let parent = getppid(), started = Date()
for window in windows { window.orderFrontRegardless(); window.displayIfNeeded() }
CATransaction.flush()
let timer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { _ in
    if getppid() != parent || kill(parent, 0) != 0 { finish() }
    if Date().timeIntervalSince(started) >= maxLifetime { finish("桌面遮蔽超过 10 秒，已自动恢复") }
}
let stdin = FileHandle.standardInput
stdin.readabilityHandler = { handle in
    let data = handle.availableData
    DispatchQueue.main.async {
        if data.isEmpty { finish() }
        if data.count <= 100 && String(data: data, encoding: .utf8) == "stop\n" { finish() }
        finish("无效的桌面遮蔽控制消息")
    }
}
let displayObserver = NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { _ in
    finish("显示器配置已变化，已恢复桌面，请重新截图")
}
let spaceObserver = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil, queue: .main) { _ in
    finish("桌面空间已变化，已恢复桌面，请重新截图")
}
signal(SIGTERM, SIG_IGN)
let signalSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
signalSource.setEventHandler { finish() }; signalSource.resume()
DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
    if !finished { emit(["type": "ready"]) }
}
application.run()
