import AppKit

@MainActor
final class Fixture: NSObject, NSApplicationDelegate {
    private var window: NSWindow?
    private let sessionID = "session-" + UUID().uuidString.lowercased()
    private let marker = "marker-" + UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "").prefix(24)
    private let status = NSTextField(labelWithString: "")
    private var recorded = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        let panel = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 440, height: 160),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        panel.title = "VEX Native Test Fixture"
        panel.setAccessibilityIdentifier("vex.native-fixture.window")

        let session = NSTextField(labelWithString: sessionID)
        session.setAccessibilityIdentifier("vex.native-fixture.session")
        status.stringValue = "Ready · \(marker) · 0"
        status.setAccessibilityIdentifier("vex.native-fixture.status")

        let button = NSButton(title: "Record test marker", target: self, action: #selector(record(_:)))
        button.setAccessibilityIdentifier("vex.native-fixture.record-test-marker")
        let content = NSStackView(views: [session, status, button])
        content.orientation = .vertical
        content.spacing = 12
        content.edgeInsets = NSEdgeInsets(top: 20, left: 20, bottom: 20, right: 20)
        panel.contentView = content
        panel.center()
        panel.makeKeyAndOrderFront(nil)
        window = panel
    }

    @objc private func record(_ button: NSButton) {
        guard !recorded else { return }
        recorded = true
        status.stringValue = "Recorded · \(marker) · 1"
        button.isEnabled = false
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }
}

@main
enum FixtureApplication {
    @MainActor
    static func main() {
        let app = NSApplication.shared
        let fixture = Fixture()
        app.delegate = fixture
        app.setActivationPolicy(.regular)
        app.run()
        withExtendedLifetime(fixture) {}
    }
}
