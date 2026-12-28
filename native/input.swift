import Foundation
import CoreGraphics
import AppKit
import ApplicationServices
import Darwin

let names: [Int64: String] = [
    0:"A",1:"S",2:"D",3:"F",4:"H",5:"G",6:"Z",7:"X",8:"C",9:"V",11:"B",
    12:"Q",13:"W",14:"E",15:"R",16:"Y",17:"T",18:"1",19:"2",20:"3",21:"4",
    22:"6",23:"5",24:"Equal",25:"9",26:"7",27:"Minus",28:"8",29:"0",30:"BracketRight",
    31:"O",32:"U",33:"BracketLeft",34:"I",35:"P",36:"Enter",37:"L",38:"J",39:"Quote",
    40:"K",41:"Semicolon",42:"Backslash",43:"Comma",44:"Slash",45:"N",46:"M",47:"Period",
    48:"Tab",49:"Space",50:"Backquote",51:"Backspace",53:"Esc",123:"Left",124:"Right",125:"Down",126:"Up"
]

func shortcut(_ code: Int64, _ flags: CGEventFlags) -> String? {
    guard flags.contains(.maskCommand) || flags.contains(.maskControl) || flags.contains(.maskAlternate),
          let key = names[code] else { return nil }
    var parts: [String] = []
    if flags.contains(.maskCommand) { parts.append("Cmd") }
    if flags.contains(.maskControl) { parts.append("Ctrl") }
    if flags.contains(.maskAlternate) { parts.append("Alt") }
    if flags.contains(.maskShift) { parts.append("Shift") }
    parts.append(key)
    return parts.joined(separator: "+")
}
func emit(_ value: [String: Any]) {
    do {
        let data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
        FileHandle.standardOutput.write(data)
        FileHandle.standardOutput.write(Data([10]))
    } catch {
        FileHandle.standardError.write(Data("Cannot encode input event: \(error)\n".utf8))
        exit(1)
    }
}
func validScrollRect(_ rect: CGRect) -> Bool {
    return [rect.minX, rect.minY, rect.width, rect.height].allSatisfy { $0.isFinite }
        && rect.minX >= 0 && rect.minY >= 0 && rect.width > 0 && rect.height > 0
        && rect.maxX <= 1 && rect.maxY <= 1
}
func topScrollWindow(_ windows: [[String:Any]], _ point: CGPoint, _ hitPID: pid_t?) -> UInt32? {
    guard let hitPID = hitPID else { return nil }
    for entry in windows {
        guard (entry[kCGWindowOwnerPID as String] as? pid_t) == hitPID,
              let layer = entry[kCGWindowLayer as String] as? Int, layer >= 0,
              (entry[kCGWindowAlpha as String] as? Double ?? 1) > 0,
              let data = entry[kCGWindowBounds as String] as? [String:Any],
              let rect = CGRect(dictionaryRepresentation:data as CFDictionary), rect.contains(point) else { continue }
        return entry[kCGWindowNumber as String] as? UInt32
    }
    return nil
}
if CommandLine.arguments.contains("--scroll-self-test") {
    let rect: [String:Any] = ["X":0,"Y":0,"Width":100,"Height":100]
    let target: [String:Any] = [kCGWindowNumber as String:UInt32(1),kCGWindowOwnerPID as String:pid_t(101),kCGWindowLayer as String:0,kCGWindowBounds as String:rect]
    let overlay: [String:Any] = [kCGWindowNumber as String:UInt32(2),kCGWindowOwnerPID as String:pid_t(202),kCGWindowLayer as String:3,kCGWindowBounds as String:rect]
    let transparent = overlay.merging([kCGWindowAlpha as String:0.0]) { _,value in value }
    let dock = overlay.merging([kCGWindowLayer as String:20,kCGWindowOwnerPID as String:pid_t(303)]) { _,value in value }
    let sibling = overlay.merging([kCGWindowOwnerPID as String:pid_t(101)]) { _,value in value }
    emit(["valid":validScrollRect(CGRect(x:0.1,y:0.1,width:0.8,height:0.8)),
          "invalid":validScrollRect(CGRect(x:0,y:0,width:0,height:1)),
          "outside":validScrollRect(CGRect(x:0.5,y:0,width:1,height:1)),
          "covered":topScrollWindow([overlay,target],CGPoint(x:50,y:50),202) == 1,
          "transparent":topScrollWindow([transparent,target],CGPoint(x:50,y:50),101) == 1,
          "noninteractiveOverlay":topScrollWindow([dock,target],CGPoint(x:50,y:50),101) == 1,
          "interactiveOverlay":topScrollWindow([dock,overlay,target],CGPoint(x:50,y:50),202) != 1,
          "sameAppOverlay":topScrollWindow([sibling,target],CGPoint(x:50,y:50),101) != 1,
          "missingHit":topScrollWindow([target],CGPoint(x:50,y:50),nil) == nil])
    exit(0)
}
func scrollWindowInfo(_ id: UInt32) -> (CGRect, pid_t)? {
    guard let entries = CGWindowListCopyWindowInfo([.optionIncludingWindow], id) as? [[String:Any]],
          let entry = entries.first, entry[kCGWindowIsOnscreen as String] as? Bool == true,
          let data = entry[kCGWindowBounds as String] as? [String:Any],
          let rect = CGRect(dictionaryRepresentation: data as CFDictionary),
          let pid = entry[kCGWindowOwnerPID as String] as? Int32 else { return nil }
    return (rect, pid)
}
func axWindowRect(_ window: AXUIElement) -> CGRect? {
    var position: CFTypeRef?, size: CFTypeRef?
    guard AXUIElementCopyAttributeValue(window, kAXPositionAttribute as CFString, &position) == .success,
          AXUIElementCopyAttributeValue(window, kAXSizeAttribute as CFString, &size) == .success,
          let position = position, let size = size,
          CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
    var point = CGPoint.zero, dimensions = CGSize.zero
    guard AXValueGetValue(unsafeBitCast(position, to: AXValue.self), .cgPoint, &point),
          AXValueGetValue(unsafeBitCast(size, to: AXValue.self), .cgSize, &dimensions) else { return nil }
    return CGRect(x: point.x, y: point.y, width: dimensions.width, height: dimensions.height)
}
func topWindowID(of owner: pid_t) -> UInt32? {
    guard let entries = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], 0) as? [[String:Any]] else { return nil }
    for entry in entries where (entry[kCGWindowOwnerPID as String] as? pid_t) == owner && (entry[kCGWindowLayer as String] as? Int) == 0 {
        return entry[kCGWindowNumber as String] as? UInt32
    }
    return nil
}
func topWindowRect(of owner: pid_t) -> CGRect? {
    guard let entries = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], 0) as? [[String:Any]] else { return nil }
    for entry in entries where (entry[kCGWindowOwnerPID as String] as? pid_t) == owner && (entry[kCGWindowLayer as String] as? Int) == 0 {
        guard let data = entry[kCGWindowBounds as String] as? [String:Any] else { return nil }
        return CGRect(dictionaryRepresentation: data as CFDictionary)
    }
    return nil
}
// The window that receives keyboard and scroll input is the app's focused window, which is not always
// the topmost window in window-server order: Chromium popups and other helper windows stay above their
// parent no matter how often the parent is raised.
func axFocusedWindowRect(_ pid: pid_t) -> CGRect? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(AXUIElementCreateApplication(pid), kAXFocusedWindowAttribute as CFString, &value) == .success,
          let value = value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return axWindowRect(unsafeBitCast(value, to: AXUIElement.self))
}
// NSWorkspace.frontmostApplication is deliberately not used anywhere in this file: calling it in the
// same run as an activation request makes the WindowServer drop that request. Measured with the same
// hand-over, same target: it lands in 0.47 s when the call is absent and never lands when it is present,
// even with an idle gap around it. The on-screen window list carries the same information — the first
// layer-0 window belongs to the frontmost app — and is safe to read at any point.
func frontWindow() -> (pid_t, UInt32)? {
    guard let entries = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], 0) as? [[String:Any]] else { return nil }
    for entry in entries {
        guard (entry[kCGWindowLayer as String] as? Int) == 0,
              (entry[kCGWindowAlpha as String] as? Double ?? 1) > 0,
              let owner = entry[kCGWindowOwnerPID as String] as? pid_t,
              let number = entry[kCGWindowNumber as String] as? UInt32 else { continue }
        return (owner, number)
    }
    return nil
}
if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--focus-window" {
    guard let id = UInt32(CommandLine.arguments[2]), let (rect, pid) = scrollWindowInfo(id),
          pid != getppid(), let application = NSRunningApplication(processIdentifier: pid) else {
        emit(["error":"所选窗口已关闭、最小化或无效"]); exit(1)
    }
    func isTargetFrontmost() -> Bool {
        guard let (owner, _) = frontWindow(), owner == pid else { return false }
        if topWindowID(of: pid) == id { return true }
        // A raise that only reorders inside the app is still a success as long as the requested window
        // is the one holding focus — that is the window scroll events are delivered to.
        if let focused = axFocusedWindowRect(pid), frameDelta(focused) <= 4 { return true }
        // Owned child windows (Chromium popups, bubbles, dropdowns) sit above the window that owns them
        // for as long as they exist, so the top-window test can never pass for a normal window while one
        // is open. A much smaller window of the same app, fully inside the target, cannot be mistaken for
        // the window the user picked; the scroll step re-checks the real hit target at the scroll point.
        guard let top = topWindowRect(of: pid), rect.contains(top),
              top.width * top.height < rect.width * rect.height * 0.3 else { return false }
        return true
    }
    // Activation on macOS 14+ is cooperative: a request from a process the WindowServer does not see as
    // frontmost is dropped, and -activate(options:) can return true while nothing happens. EasyShot has
    // just hidden or destroyed its own windows when this runs, so no single call can be trusted — every
    // rung below is verified by watching the real frontmost window instead.
    // Activation is a WindowServer round trip, and this process has to be idle for it to be accepted.
    // Measured on this machine: the same request lands in 0.30 s when the helper sleeps first and never
    // lands while the window list is being queried right before or right after it — which is what made
    // the earlier ladder walk through every rung and report failures the system had actually accepted.
    func quiet() { Thread.sleep(forTimeInterval: 0.15) }
    func settle(_ seconds: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        Thread.sleep(forTimeInterval: 0.3)
        while true {
            if isTargetFrontmost() { return true }
            if Date() >= deadline { return false }
            Thread.sleep(forTimeInterval: 0.2)
        }
    }
    // Every rung below is asynchronous: firing one is cheap, waiting for it is not. The old ladder paid
    // a fixed timeout after each rung in turn — up to six seconds on a window the system kept refusing —
    // so they now fire in the order most likely to succeed and one poll watches the result while the
    // LaunchServices hand-over is already in flight.
    var axNote = "", lsNote = "", skyNote = ""
    func ownerElement() -> AXUIElement { AXUIElementCreateApplication(pid) }
    func axWindows() -> [AXUIElement] {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(ownerElement(), kAXWindowsAttribute as CFString, &value) == .success,
              let windows = value as? [AXUIElement] else { return [] }
        return windows
    }
    func frameDelta(_ window: CGRect) -> CGFloat {
        max(abs(window.minX - rect.minX), abs(window.minY - rect.minY),
            abs(window.width - rect.width), abs(window.height - rect.height))
    }
    // Nearest match, not equality: apps do not all report their window bounds to the pixel, and a strict
    // test used to skip this rung entirely on windows that were in fact found.
    func targetAXWindow() -> (AXUIElement, CGFloat)? {
        guard AXIsProcessTrusted() else { axNote = "辅助功能未授权"; return nil }
        let windows = axWindows()
        guard !windows.isEmpty else { axNote = "目标 App 没有可用的辅助功能窗口"; return nil }
        let ranked = windows.compactMap { window -> (AXUIElement, CGFloat)? in
            axWindowRect(window).map { (window, frameDelta($0)) }
        }.sorted { $0.1 < $1.1 }
        guard let best = ranked.first, best.1 <= 24 else {
            axNote = "窗口边界不匹配（辅助功能窗口 \(windows.count) 个，最近偏差 \(Int(ranked.first?.1 ?? -1))pt）"
            return nil
        }
        return best
    }
    // Raising only reorders the window inside its app; Chromium keeps helper windows (popups, bubbles)
    // above their parent forever, so main/focused — not z-order — decide where the next scroll event
    // lands. Both the app-level frontmost bit and the window-level focus bits are asserted together.
    func axActivate() {
        _ = AXUIElementSetAttributeValue(ownerElement(), kAXFrontmostAttribute as CFString, kCFBooleanTrue)
        guard let (window, _) = targetAXWindow() else { return }
        _ = AXUIElementSetAttributeValue(window, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
        _ = AXUIElementSetAttributeValue(window, kAXMainAttribute as CFString, kCFBooleanTrue)
        _ = AXUIElementSetAttributeValue(window, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        _ = AXUIElementPerformAction(window, kAXRaiseAction as CFString)
    }
    // WindowServer keeps a per-window activation entry point that accessibility and the public API both
    // feed into but cannot target directly; naming the window id is the only way to lift one specific
    // window of an app that is already in front. Private API, so it leads the ladder but does not end it.
    func skyLightActivate() {
        typealias SetFront = @convention(c) (UnsafePointer<ProcessSerialNumber>, UInt32, UInt32) -> Int32
        typealias GetProcess = @convention(c) (pid_t, UnsafeMutablePointer<ProcessSerialNumber>) -> Int32
        guard let sky = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY),
              let setSymbol = dlsym(sky, "_SLPSSetFrontProcessWithOptions") else {
            skyNote = "无法加载 SkyLight"; return
        }
        // The Carbon lookup of a PSN is unavailable to Swift, so it is resolved dynamically as well;
        // the pseudo-PSN below is the documented fallback when that symbol cannot be found.
        var serial = ProcessSerialNumber(highLongOfPSN: 0, lowLongOfPSN: UInt32(bitPattern: pid))
        for path in ["/System/Library/Frameworks/Carbon.framework/Versions/A/Carbon",
                     "/System/Library/Frameworks/CoreServices.framework/Versions/A/CoreServices"] {
            guard let handle = dlopen(path, RTLD_LAZY), let symbol = dlsym(handle, "GetProcessForPID") else { continue }
            if unsafeBitCast(symbol, to: GetProcess.self)(pid, &serial) == 0 { break }
        }
        // 0x100 = all windows, 0x200 = user generated: the WindowServer treats this as a real switch to
        // that window instead of a background request it is free to ignore.
        let status = unsafeBitCast(setSymbol, to: SetFront.self)(&serial, id, 0x300)
        if status != 0 { skyNote = "SkyLight 激活失败（\(status)）" }
    }
    // Setting kAXFrontmost is an activation request too, so it is subject to the same cooperative gate
    // that drops -activate() from a plain helper process. LaunchServices performs the activation outside
    // this process, which is the only path the WindowServer honours unconditionally — but /usr/bin/open
    // needs a few hundred milliseconds, so it is started here and never waited for.
    func startOpen() {
        guard let bundle = application.bundleURL, bundle.pathExtension.lowercased() == "app" else {
            lsNote = "目标 App 不是独立 bundle，无法通过 LaunchServices 激活"; return
        }
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        task.arguments = ["-a", bundle.path]
        task.standardOutput = FileHandle.nullDevice
        task.standardError = FileHandle.nullDevice
        do { try task.run() } catch { lsNote = "无法调用 open：\(error.localizedDescription)" }
    }
    // A single cheap call: when EasyShot has just hidden its own window the hand-over is legitimate and
    // the system honours it, which is the fastest possible outcome (a few hundred milliseconds).
    func publicActivate() {
        _ = application.unhide()
        // Both calls are made on purpose: the hand-over can report success and still be dropped (the
        // parent may not be the frontmost app any more), and the plain call is the one that used to work.
        if #available(macOS 14.0, *), let parent = NSRunningApplication(processIdentifier: getppid()) {
            _ = application.activate(from: parent, options: [])
        }
        _ = application.activate(options: [])
    }
    func succeed() -> Never { emit(["focused":true]); exit(0) }

    // The caller usually hides its own window just before asking, so the target is already in front more
    // often than not; reading the window list costs nothing and skips the wait below in that case.
    if isTargetFrontmost() { succeed() }
    quiet(); publicActivate()
    if settle(0.7) { succeed() }
    quiet(); axActivate()
    if settle(0.6) { succeed() }
    quiet(); startOpen()
    if settle(0.9) { succeed() }
    // The app is in front by now, so the only thing left is choosing which of its windows holds focus.
    quiet(); axActivate()
    if settle(0.5) { succeed() }
    // SkyLight names a window id directly, which is the only way to lift one specific window of an app
    // that is already in front — but it is private API, so it runs after the supported paths have had
    // their turn: an early call with an unresolved process serial number disturbs the later hand-over.
    quiet(); skyLightActivate()
    if settle(0.4) { succeed() }
    // Only the failure path looks the app up by pid: it is not an activation request, so it cannot
    // disturb one.
    let frontPid = frontWindow()?.0 ?? 0
    let front = NSRunningApplication(processIdentifier: frontPid)
    // The state is spelled out because "not in front" covers three different failures: the system
    // dropped the request, the app came forward with a different window, or activation needs AX.
    let state = "前台：\(front?.localizedName ?? "未知") \(frontPid)"
        + "，它的顶层窗口：\(topWindowID(of: frontPid).map(String.init) ?? "无")"
        + "，焦点窗口：\(axFocusedWindowRect(pid).map { "\(Int($0.minX)),\(Int($0.minY)) \(Int($0.width))x\(Int($0.height))" } ?? "无")"
        + "，目标窗口：\(id)"
        + [axNote, lsNote, skyNote].filter { !$0.isEmpty }.map { "，\($0)" }.joined()
    if frontPid == pid {
        emit(["error":"已切换到所选窗口的 App，但它的前台窗口不是这个窗口（\(state)）；请先点一下该窗口后重试"]); exit(1)
    }
    guard AXIsProcessTrusted() else {
        emit(["error":"自动显示所选窗口需要辅助功能授权（\(state)）。请到系统设置 → 隐私与安全性 → 辅助功能允许运行 EasyShot 的 App（开发版为 EasyShot Dev），或先手动显示目标窗口后重试。"]); exit(1)
    }
    emit(["error":"所选窗口未能切换到前台，录制尚未开始（\(state)）"]); exit(1)
}
if CommandLine.arguments == [CommandLine.arguments[0], "--capture-windows"] {
    guard let entries = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], 0) as? [[String:Any]] else {
        emit(["type":"error","error":"无法读取当前桌面窗口边界"]); exit(1)
    }
    var windows: [[String:Any]] = []
    for entry in entries {
        guard windows.count < 128,
              (entry[kCGWindowLayer as String] as? Int) == 0,
              (entry[kCGWindowAlpha as String] as? Double ?? 1) > 0,
              (entry[kCGWindowOwnerPID as String] as? pid_t) != getppid(),
              let id = entry[kCGWindowNumber as String] as? UInt32,
              let data = entry[kCGWindowBounds as String] as? [String:Any],
              let rect = CGRect(dictionaryRepresentation: data as CFDictionary),
              rect.width > 0, rect.height > 0 else { continue }
        let owner = String((entry[kCGWindowOwnerName as String] as? String ?? "窗口").prefix(160))
        windows.append(["id":String(id), "name":"\(owner) · \(id)",
                        "bounds":["x":rect.minX,"y":rect.minY,"width":rect.width,"height":rect.height]])
    }
    do {
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: windows))
        FileHandle.standardOutput.write(Data([10]))
    } catch {
        emit(["type":"error","error":"无法编码窗口边界"]); exit(1)
    }
    exit(0)
}
// Front-to-back order of the on-screen list makes the first non-EasyShot layer-0 window the one the
// user is looking at; asking NSWorkspace instead would return EasyShot itself when its menu was used.
if CommandLine.arguments == [CommandLine.arguments[0], "--active-window"] {
    guard let entries = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], 0) as? [[String:Any]] else {
        emit(["type":"error","error":"无法读取当前桌面窗口"]); exit(1)
    }
    for entry in entries {
        guard (entry[kCGWindowLayer as String] as? Int) == 0,
              (entry[kCGWindowAlpha as String] as? Double ?? 1) > 0,
              (entry[kCGWindowOwnerPID as String] as? pid_t) != getppid(),
              let id = entry[kCGWindowNumber as String] as? UInt32,
              let data = entry[kCGWindowBounds as String] as? [String:Any],
              let rect = CGRect(dictionaryRepresentation: data as CFDictionary),
              rect.width >= 80, rect.height >= 80 else { continue }
        let owner = String((entry[kCGWindowOwnerName as String] as? String ?? "窗口").prefix(160))
        emit(["id":String(id), "name":owner,
              "bounds":["x":rect.minX,"y":rect.minY,"width":rect.width,"height":rect.height]])
        exit(0)
    }
    emit(["type":"error","error":"没有找到可截取的当前窗口"]); exit(1)
}
if CommandLine.arguments.contains("--window-info") {
    guard CommandLine.arguments.count == 3, let id = UInt32(CommandLine.arguments[2]),
          let (rect,_) = scrollWindowInfo(id) else {
        emit(["type":"error","error":"目标窗口已关闭、最小化或无法读取坐标"]); exit(1)
    }
    emit(["x":rect.minX,"y":rect.minY,"width":rect.width,"height":rect.height]); exit(0)
}
func runScroll() {
    let args = CommandLine.arguments
    guard args.count == 7, let id = UInt32(args[2]),
          let x = Double(args[3]), let y = Double(args[4]),
          let width = Double(args[5]), let height = Double(args[6]) else {
        emit(["type":"error","error":"无效的自动滚动参数"]); return
    }
    let normalized = CGRect(x:x,y:y,width:width,height:height)
    guard validScrollRect(normalized) else {
        emit(["type":"error","error":"自动滚动选区必须位于目标窗口内"]); return
    }
    func target() -> (CGRect, pid_t)? {
        return scrollWindowInfo(id)
    }
    guard let (bounds, pid) = target(), bounds.width > 0, bounds.height > 0,
          pid != getpid() else {
        emit(["type":"error","error":"目标窗口已关闭、最小化或无效"]); return
    }
    if !CGPreflightPostEventAccess() {
        _ = CGRequestPostEventAccess()
        emit(["type":"error","error":"自动滚动需要系统设置 → 隐私与安全性 → 辅助功能授权运行 EasyShot 的 App（开发版为 EasyShot Dev），然后重启应用；不需要读取输入监控。"])
        return
    }
    // The wheel event is delivered to whichever window sits under the cursor, so a popup, dropdown or
    // floating toolbar that the app keeps above its own window would swallow every step — and the hit
    // test would report "covered" even though the window itself is in front. The crop rectangle is what
    // defines the output, so instead of failing, step from another point inside the same selection.
    var point = CGPoint(x:bounds.minX + (normalized.minX + normalized.width/2) * bounds.width,
                        y:bounds.minY + (normalized.minY + normalized.height/2) * bounds.height)
    let original = CGEvent(source:nil)?.location
    var moved = false
    defer {
        if moved, let original = original, let current = CGEvent(source:nil)?.location,
           hypot(current.x-point.x,current.y-point.y) < 3 {
            CGEvent(mouseEventSource:nil,mouseType:.mouseMoved,mouseCursorPosition:original,mouseButton:.left)?.post(tap:.cghidEventTap)
        }
    }
    func unobstructed(_ candidate: CGPoint) -> Bool {
        var hit: AXUIElement?
        guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(),Float(candidate.x),Float(candidate.y),&hit) == .success,
              let hit = hit else { return false }
        var owner: pid_t = 0
        guard AXUIElementGetPid(hit,&owner) == .success, owner == pid,
              let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],0) as? [[String:Any]] else { return false }
        // Dock can have a transparent screen-sized rectangle; only the actual input owner counts.
        return topScrollWindow(windows,candidate,owner) == id
    }
    func frontmost() -> Bool { unobstructed(point) }
    // Centre first: it is both the most representative point of the selection and the one the user saw
    // when picking it. The rest only run when the centre is covered.
    let fractions: [(CGFloat, CGFloat)] = [(0.5,0.5),(0.5,0.3),(0.5,0.7),(0.3,0.5),(0.7,0.5),(0.3,0.3),(0.7,0.7),(0.3,0.7),(0.7,0.3)]
    NSRunningApplication(processIdentifier:pid)?.activate(options:[])
    Thread.sleep(forTimeInterval:0.4)
    if !frontmost() {
        for (fx, fy) in fractions {
            let candidate = CGPoint(x:bounds.minX + (normalized.minX + normalized.width*fx) * bounds.width,
                                    y:bounds.minY + (normalized.minY + normalized.height*fy) * bounds.height)
            if unobstructed(candidate) { point = candidate; break }
        }
    }
    guard frontmost(), let move = CGEvent(mouseEventSource:nil,mouseType:.mouseMoved,mouseCursorPosition:point,mouseButton:.left) else {
        // Two different failures end up here: the window never came to the front, or it is in front but
        // every sampled point inside the selection is covered, so the wheel event would land elsewhere.
        let inFront = frontWindow()?.0 == pid
        emit(["type":"error","error": inFront
            ? "选区被悬浮面板或其他窗口遮挡，滚轮事件到不了目标窗口；请把选区移开这块区域后重试"
            : "所选窗口未在前台或选区被遮挡，请先显示目标窗口后重试"]); return
    }
    move.post(tap:.cghidEventTap); moved = true
    emit(["type":"ready"])
    let parent = getppid()
    // Every frame on macOS is a ScreenCaptureKit grab, several times the cost of a Windows capture, so
    // the same page needs a longer wall clock before the limit is reached. The step count is unchanged.
    let deadline = Date().addingTimeInterval(180)
    var steps = 0
    while true {
        var descriptor = pollfd(fd:STDIN_FILENO,events:Int16(POLLIN),revents:0)
        let result = poll(&descriptor,1,10000)
        guard result > 0, getppid() == parent, descriptor.revents & Int16(POLLIN) != 0,
              let command = readLine(), command != "stop" else { return }
        guard command == "step", steps < 200, Date() < deadline,
              let (current,currentPID) = target(), current == bounds, currentPID == pid, frontmost(),
              let cursor = CGEvent(source:nil)?.location, hypot(cursor.x-point.x,cursor.y-point.y) < 3 else {
            emit(["type":"error","error":"已停止：鼠标被移动、目标窗口被遮挡/移动/关闭或滚动请求无效"]); return
        }
        // About 12 % of the selection: each frame keeps most of the viewport
        // overlapping the last one, which is what alignment has to work with. The cap only binds for
        // selections taller than ~1000 pt, and even then never past 35 % of the selection.
        let region = max(1, normalized.height*bounds.height)
        let amount = Int32(min(region*0.35, min(240, max(16, region*0.12))))
        guard let event = CGEvent(scrollWheelEvent2Source:nil,units:.pixel,wheelCount:1,wheel1:-amount,wheel2:0,wheel3:0) else {
            emit(["type":"error","error":"无法创建自动滚轮事件"]); return
        }
        event.location = point
        event.post(tap:.cghidEventTap)
        steps += 1
        emit(["type":"step"])
    }
}
if CommandLine.arguments.contains("--scroll") {
    runScroll(); exit(0)
}
if CommandLine.arguments.contains("--self-test") {
    emit(["plain": shortcut(0, []) as Any? ?? NSNull(),
          "shiftOnly": shortcut(0, [.maskShift]) as Any? ?? NSNull(),
          "shortcut": shortcut(25, [.maskCommand, .maskShift]) as Any? ?? NSNull(),
          "unknown": shortcut(9999, [.maskCommand]) as Any? ?? NSNull()])
    exit(0)
}
if CommandLine.arguments.contains("--check") {
    emit(["allowed": CGPreflightListenEventAccess()])
    exit(0)
}
// Asking is not the same as checking: a refused app that only ever calls
// CGPreflightScreenCaptureAccess stays refused forever, because macOS creates the
// Screen Recording entry only when the app actually requests access.
if CommandLine.arguments.contains("--request-screen") {
    emit(["preflight": CGPreflightScreenCaptureAccess(), "granted": CGRequestScreenCaptureAccess()])
    exit(0)
}
guard CommandLine.arguments.count == 3,
      ["screen", "window"].contains(CommandLine.arguments[1]),
      let sourceID = UInt32(CommandLine.arguments[2]) else {
    emit(["type":"error","error":"无效的原生输入来源"]); exit(1)
}
enum InputSource {
    static var kind = ""
    static var id: UInt32 = 0
}
InputSource.kind = CommandLine.arguments[1]
InputSource.id = sourceID
func bounds() -> CGRect? {
    if InputSource.kind == "screen" { return CGDisplayBounds(InputSource.id) }
    guard let windows = CGWindowListCopyWindowInfo([.optionIncludingWindow], CGWindowID(InputSource.id)) as? [[String:Any]],
          let entry = windows.first, let data = entry[kCGWindowBounds as String] as? [String: Any],
          let rect = CGRect(dictionaryRepresentation: data as CFDictionary) else { return nil }
    return rect
}
func pointer(_ type: String, _ location: CGPoint) {
    guard let rect = bounds(), rect.width > 0, rect.height > 0 else {
        emit(["type":"error","error":"录制窗口已关闭或无法取得窗口坐标"]); exit(1)
    }
    emit(["type":type,"x":location.x,"y":location.y,
          "bounds":["x":rect.minX,"y":rect.minY,"width":rect.width,"height":rect.height]])
}
if !CGPreflightListenEventAccess() {
    _ = CGRequestListenEventAccess()
    emit(["type":"error","error":"需要在系统设置的隐私与安全性 → 输入监控中授权运行 EasyShot 的 App（开发版为 EasyShot Dev），然后重启应用；不采集普通输入文字。"])
    exit(2)
}
let mask = (CGEventMask(1) << CGEventType.keyDown.rawValue)
    | (CGEventMask(1) << CGEventType.leftMouseDown.rawValue)
    | (CGEventMask(1) << CGEventType.rightMouseDown.rawValue)
    | (CGEventMask(1) << CGEventType.otherMouseDown.rawValue)
let callback: CGEventTapCallBack = { _, type, event, _ in
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        emit(["type":"error","error":"系统已暂停输入监控，录制将停止以避免遗漏所选效果"]); exit(3)
    }
    if type == .keyDown {
        if let label = shortcut(event.getIntegerValueField(.keyboardEventKeycode), event.flags) {
            emit(["type":"shortcut","label":label])
            if label == "Cmd+Shift+9" || label == "Ctrl+Shift+9" { emit(["type":"zoom"]) }
        }
    } else { pointer("click", event.location) }
    return Unmanaged.passUnretained(event)
}
guard bounds() != nil,
      let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
                                 eventsOfInterest: mask, callback: callback, userInfo: nil) else {
    emit(["type":"error","error":"无法创建全局输入监控，请检查输入监控或辅助功能授权"]); exit(2)
}
let runSource = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
CFRunLoopAddSource(CFRunLoopGetCurrent(), runSource, .commonModes)
CGEvent.tapEnable(tap: tap, enable: true)
emit(["type":"ready"])
let timer = CFRunLoopTimerCreateWithHandler(kCFAllocatorDefault, CFAbsoluteTimeGetCurrent(), 1.0 / 30, 0, 0) { _ in
    if getppid() == 1 { exit(0) }
    if let event = CGEvent(source: nil) { pointer("pointer", event.location) }
}
CFRunLoopAddTimer(CFRunLoopGetCurrent(), timer, .commonModes)
RunLoop.current.run()
