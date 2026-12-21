import AppKit

// LaunchServices must open this exact bundle, even when another version is installed.
let bundle = URL(fileURLWithPath: CommandLine.arguments[1]).resolvingSymlinksInPath()
let profile = URL(fileURLWithPath: CommandLine.arguments[2])
try FileManager.default.createDirectory(at: profile, withIntermediateDirectories: false)
try Data(#"{"preferences":{"autoUpdate":false,"autoPing":false}}"#.utf8)
    .write(to: profile.appendingPathComponent("devices.json"))

let config = NSWorkspace.OpenConfiguration()
config.createsNewApplicationInstance = true
config.activates = false
config.arguments = ["--user-data-dir=" + profile.path]
var launched: NSRunningApplication?
var failure: Error?
NSWorkspace.shared.openApplication(at: bundle, configuration: config) { application, error in
    launched = application
    failure = error
}

func waitUntil(_ seconds: TimeInterval, _ condition: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(seconds)
    while !condition() {
        if Date() >= deadline { return false }
        RunLoop.current.run(until: Date().addingTimeInterval(0.2))
    }
    return true
}

func hasHomeWindow(_ pid: pid_t) -> Bool {
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], 0)
        as? [[String: Any]] ?? []
    return windows.contains { window in
        guard window[kCGWindowOwnerPID as String] as? pid_t == pid,
              window[kCGWindowLayer as String] as? Int == 0,
              let bounds = window[kCGWindowBounds as String] as? [String: Double]
        else { return false }
        return (bounds["Width"] ?? 0) >= 760 && (bounds["Height"] ?? 0) >= 570
    }
}

guard waitUntil(30, { launched != nil || failure != nil }),
      let app = launched, app.bundleURL?.resolvingSymlinksInPath() == bundle else {
    print("LaunchServices failed to open LinkDesk", failure?.localizedDescription ?? bundle.path)
    exit(1)
}
let ready = waitUntil(30) { app.isTerminated || hasHomeWindow(app.processIdentifier) }
let showedHome = ready && !app.isTerminated
if !app.isTerminated { app.terminate() }
guard waitUntil(10, { app.isTerminated }) else {
    app.forceTerminate()
    print("LinkDesk did not exit normally")
    exit(1)
}
guard showedHome else {
    print("LinkDesk did not show its home window")
    exit(1)
}
print("PASS installed LinkDesk opened its home window and quit")
