import AppKit
import ApplicationServices
import CoreGraphics
import CryptoKit
import ScreenCaptureKit
import Security

private let fixtureBundle = "org.vex.fixture.native-marker"
private let prefix = "vex.native-fixture."
private let targetName = "Record test marker"
private let nodeLimit = 48

private enum Refusal: String, Error {
    case arguments, permission, capturePermission, process, build, window, tree, target
    case bundle, executable, launch, baseline, changed, surface, display, capture, deadline
}

private struct TargetProcess: Equatable {
    let pid: pid_t
    let launched: Date
}

private struct WindowBounds: Encodable, Equatable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double

    init(_ rect: CGRect) {
        x = rect.origin.x
        y = rect.origin.y
        width = rect.width
        height = rect.height
    }
}

private struct WindowSurface {
    let window: SCWindow
    let bounds: CGRect
    let displayUUID: String
}

private struct SurfaceDigest {
    let width: Int
    let height: Int
    let sha256: String
}

// Immutable framework results return to the main-actor probe through callbacks.
private struct ShareableContentResult: @unchecked Sendable {
    let value: SCShareableContent
}

private struct CapturedImage: @unchecked Sendable {
    let value: CGImage
}

private struct Evidence: Encodable {
    let pid: pid_t
    let launchedAt: Double
    let session: String
    let status: String
    let marker: String
    let count: Int
    let matchCount: Int
    let windowMatchCount: Int
    let windowID: CGWindowID
    let windowBounds: WindowBounds
    let displayUUID: String
    let surfaceSource: String
    let surfaceWidth: Int
    let surfaceHeight: Int
    let surfaceSHA256: String
    let accessWindowMatchedTwice: Bool
    let targetMatchedTwice: Bool
    let elapsedUs: UInt64
}

@MainActor
private struct Probe {
    let executable: URL
    let requirement: SecRequirement
    let clock = DispatchTime.now().uptimeNanoseconds

    func checkpoint() throws {
        guard DispatchTime.now().uptimeNanoseconds - clock <= 500_000_000 else {
            throw Refusal.deadline
        }
    }

    func process() throws -> TargetProcess {
        try checkpoint()
        guard let foreground = NSWorkspace.shared.frontmostApplication,
              !foreground.isTerminated else { throw Refusal.process }
        guard foreground.bundleIdentifier == fixtureBundle else { throw Refusal.bundle }
        guard foreground.executableURL?.resolvingSymlinksInPath() == executable else {
            throw Refusal.executable
        }
        guard let launched = foreground.launchDate else { throw Refusal.launch }
        let pid = foreground.processIdentifier
        let attributes = [kSecGuestAttributePid as String: pid] as CFDictionary
        var guest: SecCode?
        guard SecCodeCopyGuestWithAttributes(nil, attributes, [], &guest) == errSecSuccess,
              let guest,
              SecCodeCheckValidity(guest, [], requirement) == errSecSuccess else {
            throw Refusal.build
        }
        return TargetProcess(pid: pid, launched: launched)
    }

    func value(_ element: AXUIElement, _ key: String) throws -> CFTypeRef? {
        try checkpoint()
        guard AXUIElementSetMessagingTimeout(element, 0.04) == .success else { throw Refusal.tree }
        var raw: CFTypeRef?
        switch AXUIElementCopyAttributeValue(element, key as CFString, &raw) {
        case .success:
            guard let raw else { throw Refusal.tree }
            return raw
        case .attributeUnsupported, .noValue:
            return nil
        default:
            throw Refusal.tree
        }
    }

    func window(_ owner: TargetProcess) throws -> AXUIElement {
        let app = AXUIElementCreateApplication(owner.pid)
        guard try value(app, kAXFrontmostAttribute) as? Bool == true,
              try value(app, kAXHiddenAttribute) as? Bool == false,
              let item = try value(app, kAXFocusedWindowAttribute),
              CFGetTypeID(item) == AXUIElementGetTypeID() else { throw Refusal.window }
        let window = unsafeDowncast(item, to: AXUIElement.self)
        guard try value(window, kAXRoleAttribute) as? String == kAXWindowRole,
              try value(window, kAXMinimizedAttribute) as? Bool == false,
              try value(window, kAXIdentifierAttribute) as? String == prefix + "window" else {
            throw Refusal.window
        }
        return window
    }

    func assertOwner(_ node: AXUIElement, _ owner: TargetProcess) throws {
        var pid: pid_t = 0
        guard AXUIElementGetPid(node, &pid) == .success, pid == owner.pid else {
            throw Refusal.tree
        }
    }

    func nodes(_ root: AXUIElement, _ owner: TargetProcess) throws -> [String: AXUIElement] {
        let wanted = Set(["record-test-marker", "session", "status"].map { prefix + $0 })
        var queue = [root]
        var visited: [AXUIElement] = []
        var found: [String: AXUIElement] = [:]
        while !queue.isEmpty {
            try checkpoint()
            let node = queue.removeFirst()
            try assertOwner(node, owner)
            guard visited.count < nodeLimit,
                  !visited.contains(where: { CFEqual($0, node) }) else { throw Refusal.tree }
            visited.append(node)
            guard let role = try value(node, kAXRoleAttribute) as? String else { throw Refusal.tree }
            if let id = try value(node, kAXIdentifierAttribute) as? String, wanted.contains(id) {
                guard found[id] == nil else { throw Refusal.target }
                found[id] = node
            }
            if let raw = try value(node, kAXChildrenAttribute) {
                guard let children = raw as? [AXUIElement],
                      children.count <= nodeLimit - visited.count - queue.count else {
                    throw Refusal.tree
                }
                queue.append(contentsOf: children)
            } else if ![kAXButtonRole, kAXStaticTextRole].contains(role) {
                throw Refusal.tree
            }
        }
        guard found.count == wanted.count else { throw Refusal.target }
        return found
    }

    func status(_ node: AXUIElement) throws -> String {
        guard try value(node, kAXRoleAttribute) as? String == kAXStaticTextRole,
              let text = try value(node, kAXValueAttribute) as? String,
              text.utf8.count <= 80 else { throw Refusal.baseline }
        return text
    }

    func verifyTarget(_ button: AXUIElement) throws {
        guard try value(button, kAXRoleAttribute) as? String == kAXButtonRole,
              try value(button, kAXTitleAttribute) as? String == targetName,
              try value(button, kAXEnabledAttribute) as? Bool == true else {
            throw Refusal.target
        }
        // This probe exports no visibility attestation. Native occlusion and
        // display qualification are separate gates before preflight eligibility.
    }

    func axBounds(_ element: AXUIElement) throws -> CGRect {
        guard let rawPosition = try value(element, kAXPositionAttribute),
              CFGetTypeID(rawPosition) == AXValueGetTypeID(),
              let rawSize = try value(element, kAXSizeAttribute),
              CFGetTypeID(rawSize) == AXValueGetTypeID() else { throw Refusal.window }
        let position = unsafeDowncast(rawPosition, to: AXValue.self)
        let size = unsafeDowncast(rawSize, to: AXValue.self)
        guard AXValueGetType(position) == .cgPoint,
              AXValueGetType(size) == .cgSize else { throw Refusal.window }
        var point = CGPoint.zero
        var extent = CGSize.zero
        guard AXValueGetValue(position, .cgPoint, &point),
              AXValueGetValue(size, .cgSize, &extent),
              point.x.isFinite, point.y.isFinite,
              extent.width.isFinite, extent.height.isFinite,
              extent.width > 0, extent.height > 0 else { throw Refusal.window }
        return CGRect(origin: point, size: extent)
    }

    func displayUUID(for bounds: CGRect) throws -> String {
        var displays = [CGDirectDisplayID](repeating: 0, count: 16)
        var count: UInt32 = 0
        guard CGGetDisplaysWithRect(bounds, UInt32(displays.count), &displays, &count) == .success,
              count == 1 else { throw Refusal.display }
        let display = displays[0]
        guard CGDisplayBounds(display).contains(bounds),
              let uuid = CGDisplayCreateUUIDFromDisplayID(display)?.takeRetainedValue() else {
            throw Refusal.display
        }
        return CFUUIDCreateString(kCFAllocatorDefault, uuid) as String
    }

    func fixtureWindow(_ owner: TargetProcess, _ axWindow: AXUIElement) async throws -> WindowSurface {
        let axRect = try axBounds(axWindow)
        guard axRect.width <= 1024, axRect.height <= 768,
              CGPreflightScreenCaptureAccess() else {
            throw Refusal.capturePermission
        }
        let result: ShareableContentResult = try await withCheckedThrowingContinuation { continuation in
            SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: true) { content, error in
                if let error {
                    continuation.resume(throwing: error)
                } else if let content {
                    continuation.resume(returning: ShareableContentResult(value: content))
                } else {
                    continuation.resume(throwing: Refusal.surface)
                }
            }
        }
        let content = result.value
        let matches = content.windows.filter { window in
            window.owningApplication?.processID == owner.pid &&
            window.title == "VEX Native Test Fixture" &&
            window.windowLayer == 0 && window.isOnScreen &&
            window.windowID != 0 &&
            window.frame.width > 0 && window.frame.height > 0 &&
            window.frame.width <= 1024 && window.frame.height <= 768 &&
            abs(window.frame.minX - axRect.minX) <= 2 &&
            abs(window.frame.minY - axRect.minY) <= 2 &&
            abs(window.frame.width - axRect.width) <= 4 &&
            abs(window.frame.height - axRect.height) <= 4
        }
        guard matches.count == 1, let window = matches.first else { throw Refusal.surface }
        return WindowSurface(
            window: window,
            bounds: window.frame,
            displayUUID: try displayUUID(for: window.frame)
        )
    }

    func captureWindow(_ target: WindowSurface) async throws -> SurfaceDigest {
        guard CGPreflightScreenCaptureAccess() else { throw Refusal.capturePermission }
        try checkpoint()
        let filter = SCContentFilter(desktopIndependentWindow: target.window)
        let configuration = SCStreamConfiguration()
        configuration.width = max(1, Int(target.bounds.width.rounded(.up)))
        configuration.height = max(1, Int(target.bounds.height.rounded(.up)))
        configuration.showsCursor = false
        configuration.capturesAudio = false
        configuration.includeChildWindows = false
        configuration.ignoreShadowsSingleWindow = true
        configuration.queueDepth = 1
        guard configuration.width <= 1024, configuration.height <= 768 else {
            throw Refusal.capture
        }
        let result: CapturedImage = try await withCheckedThrowingContinuation { continuation in
            SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration) { image, error in
                if let error {
                    continuation.resume(throwing: error)
                } else if let image {
                    continuation.resume(returning: CapturedImage(value: image))
                } else {
                    continuation.resume(throwing: Refusal.capture)
                }
            }
        }
        let image = result.value
        guard image.width == configuration.width,
              image.height == configuration.height,
              image.width <= 1024, image.height <= 768,
              image.bytesPerRow > 0, image.bytesPerRow <= 4096,
              image.bytesPerRow * image.height <= 4 * 1024 * 1024,
              let provider = image.dataProvider,
              let raw = provider.data else { throw Refusal.capture }
        let data = raw as Data
        guard !data.isEmpty, data.count <= 4 * 1024 * 1024 else { throw Refusal.capture }
        let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        try checkpoint()
        return SurfaceDigest(width: image.width, height: image.height, sha256: digest)
    }

    func run() async throws -> Evidence {
        guard AXIsProcessTrusted() else { throw Refusal.permission }
        let owner = try process()
        let root = try window(owner)
        let first = try nodes(root, owner)
        guard let button = first[prefix + "record-test-marker"],
              let sessionNode = first[prefix + "session"],
              let statusNode = first[prefix + "status"] else { throw Refusal.target }
        try verifyTarget(button)
        let session = try status(sessionNode)
        let baseline = try status(statusNode)
        let parts = baseline.components(separatedBy: " · ")
        guard session.wholeMatch(of: /session-[a-f0-9-]{36}/) != nil,
              parts.count == 3, parts[0] == "Ready", parts[2] == "0",
              parts[1].wholeMatch(of: /marker-[a-f0-9]{24}/) != nil else {
            throw Refusal.baseline
        }

        guard try process() == owner else { throw Refusal.changed }
        let checkedRoot = try window(owner)
        guard CFEqual(checkedRoot, root) else { throw Refusal.changed }
        let second = try nodes(checkedRoot, owner)
        guard first.allSatisfy({ key, item in second[key].map { CFEqual(item, $0) } == true }),
              try status(sessionNode) == session,
              try status(statusNode) == baseline else { throw Refusal.changed }
        try verifyTarget(button)
        let surfaceTarget = try await fixtureWindow(owner, root)
        let surface = try await captureWindow(surfaceTarget)
        let confirmedSurface = try await fixtureWindow(owner, root)
        guard try process() == owner, CFEqual(try window(owner), root),
              confirmedSurface.window.windowID == surfaceTarget.window.windowID,
              confirmedSurface.bounds == surfaceTarget.bounds,
              confirmedSurface.displayUUID == surfaceTarget.displayUUID,
              try status(sessionNode) == session,
              try status(statusNode) == baseline else { throw Refusal.changed }
        try checkpoint()

        return Evidence(
            pid: owner.pid, launchedAt: owner.launched.timeIntervalSince1970,
            session: session, status: baseline, marker: parts[1], count: 0,
            matchCount: 1, windowMatchCount: 1, windowID: surfaceTarget.window.windowID,
            windowBounds: WindowBounds(surfaceTarget.bounds),
            displayUUID: surfaceTarget.displayUUID,
            surfaceSource: "fixture-window",
            surfaceWidth: surface.width, surfaceHeight: surface.height,
            surfaceSHA256: surface.sha256,
            accessWindowMatchedTwice: true, targetMatchedTwice: true,
            elapsedUs: (DispatchTime.now().uptimeNanoseconds - clock) / 1000
        )
    }
}

@main
private enum Main {
    @MainActor
    static func main() async {
        do {
            let args = CommandLine.arguments
            guard args.count == 3, args[1].hasPrefix("/"),
                  args[2].wholeMatch(of: /[a-fA-F0-9]{40}/) != nil else { throw Refusal.arguments }
            let path = URL(fileURLWithPath: args[1]).resolvingSymlinksInPath()
            guard path.lastPathComponent == "VexNativeTestFixture" else { throw Refusal.arguments }
            var requirement: SecRequirement?
            let rule = "cdhash H\"\(args[2])\"" as CFString
            guard SecRequirementCreateWithString(rule, [], &requirement) == errSecSuccess,
                  let requirement else { throw Refusal.build }
            let evidence = try await Probe(executable: path, requirement: requirement).run()
            let encoded = try JSONEncoder().encode(evidence)
            FileHandle.standardOutput.write(encoded + Data([10]))
        } catch {
            let reason = (error as? Refusal)?.rawValue ?? "unexpected"
            FileHandle.standardError.write(Data("Fixture evidence refused: \(reason)\n".utf8))
            exit(1)
        }
    }
}
