import AppKit
import ApplicationServices
import Security

private let fixtureBundle = "org.vex.fixture.native-marker"
private let prefix = "vex.native-fixture."
private let targetName = "Record test marker"
private let nodeLimit = 48

private enum Refusal: String, Error {
    case arguments, permission, process, build, window, tree, target, baseline, changed, deadline
}

private struct TargetProcess: Equatable {
    let pid: pid_t
    let launched: Date
}

private struct Evidence: Encodable {
    let pid: pid_t
    let launchedAt: Double
    let session: String
    let status: String
    let marker: String
    let count: Int
    let matchCount: Int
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
              foreground.bundleIdentifier == fixtureBundle,
              foreground.executableURL?.resolvingSymlinksInPath() == executable,
              let launched = foreground.launchDate,
              !foreground.isTerminated else { throw Refusal.process }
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

    func run() throws -> Evidence {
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
        guard try process() == owner, CFEqual(try window(owner), root) else { throw Refusal.changed }
        try checkpoint()

        return Evidence(
            pid: owner.pid, launchedAt: owner.launched.timeIntervalSince1970,
            session: session, status: baseline, marker: parts[1], count: 0,
            matchCount: 1, accessWindowMatchedTwice: true, targetMatchedTwice: true,
            elapsedUs: (DispatchTime.now().uptimeNanoseconds - clock) / 1000
        )
    }
}

@main
private enum Main {
    @MainActor
    static func main() {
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
            let evidence = try Probe(executable: path, requirement: requirement).run()
            let encoded = try JSONEncoder().encode(evidence)
            FileHandle.standardOutput.write(encoded + Data([10]))
        } catch {
            let reason = (error as? Refusal)?.rawValue ?? "unexpected"
            FileHandle.standardError.write(Data("Fixture evidence refused: \(reason)\n".utf8))
            exit(1)
        }
    }
}
