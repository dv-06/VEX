import Darwin
import Foundation

enum Refusal: String, Error {
    case arguments, permission, capturePermission, frontmostUnavailable, processTerminated
    case build, window, tree, target
    case bundle, executable, launch, baseline, changed, surface, display, capture, deadline
}

struct TargetProcess: Equatable {
    let pid: pid_t
    let launched: Date
}

struct ProcessIdentityEvidence {
    let pid: pid_t
    let terminated: Bool
    let bundleIdentifier: String?
    let executableURL: URL?
    let launched: Date?
}

func establishTargetProcess(
    _ evidence: ProcessIdentityEvidence?,
    expectedBundle: String,
    expectedExecutable: URL,
    verifyCode: (pid_t) throws -> Bool
) throws -> TargetProcess {
    guard let evidence else { throw Refusal.frontmostUnavailable }
    guard !evidence.terminated else { throw Refusal.processTerminated }
    guard evidence.bundleIdentifier == expectedBundle else { throw Refusal.bundle }
    guard evidence.executableURL?.resolvingSymlinksInPath() == expectedExecutable else {
        throw Refusal.executable
    }
    guard let launched = evidence.launched else { throw Refusal.launch }
    guard try verifyCode(evidence.pid) else { throw Refusal.build }
    return TargetProcess(pid: evidence.pid, launched: launched)
}

func hasSameProcess(_ current: TargetProcess, _ expected: TargetProcess) -> Bool {
    current == expected
}

func hasSameOwner(_ currentPid: pid_t, _ expectedPid: pid_t) -> Bool {
    currentPid == expectedPid
}

func hasSameSession(_ current: String, _ expected: String) -> Bool {
    current == expected
}
