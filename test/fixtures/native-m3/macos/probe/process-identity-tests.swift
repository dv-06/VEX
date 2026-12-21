import Foundation

@main
private enum ProcessIdentityTests {
    static func main() throws {
        let expectedExecutable = URL(fileURLWithPath: "/Applications/VEXFixture.app/Contents/MacOS/VexFixture")
        let launched = Date(timeIntervalSince1970: 1_766_000_000)
        let correct = ProcessIdentityEvidence(
            pid: 42,
            terminated: false,
            bundleIdentifier: "org.vex.fixture.native-marker",
            executableURL: expectedExecutable,
            launched: launched
        )
        let owner = try establishTargetProcess(
            correct,
            expectedBundle: "org.vex.fixture.native-marker",
            expectedExecutable: expectedExecutable,
            verifyCode: { $0 == 42 }
        )
        precondition(owner == TargetProcess(pid: 42, launched: launched))

        expectRefusal(.frontmostUnavailable) {
            _ = try establishTargetProcess(
                nil,
                expectedBundle: "org.vex.fixture.native-marker",
                expectedExecutable: expectedExecutable,
                verifyCode: { _ in true }
            )
        }
        expectRefusal(.processTerminated) {
            _ = try establishTargetProcess(
                ProcessIdentityEvidence(
                    pid: 42,
                    terminated: true,
                    bundleIdentifier: correct.bundleIdentifier,
                    executableURL: correct.executableURL,
                    launched: correct.launched
                ),
                expectedBundle: "org.vex.fixture.native-marker",
                expectedExecutable: expectedExecutable,
                verifyCode: { _ in true }
            )
        }
        expectRefusal(.bundle) {
            _ = try establishTargetProcess(
                ProcessIdentityEvidence(
                    pid: 42,
                    terminated: false,
                    bundleIdentifier: "org.vex.other",
                    executableURL: expectedExecutable,
                    launched: launched
                ),
                expectedBundle: "org.vex.fixture.native-marker",
                expectedExecutable: expectedExecutable,
                verifyCode: { _ in true }
            )
        }
        expectRefusal(.executable) {
            _ = try establishTargetProcess(
                ProcessIdentityEvidence(
                    pid: 42,
                    terminated: false,
                    bundleIdentifier: correct.bundleIdentifier,
                    executableURL: URL(fileURLWithPath: "/tmp/other"),
                    launched: launched
                ),
                expectedBundle: "org.vex.fixture.native-marker",
                expectedExecutable: expectedExecutable,
                verifyCode: { _ in true }
            )
        }
        expectRefusal(.launch) {
            _ = try establishTargetProcess(
                ProcessIdentityEvidence(
                    pid: 42,
                    terminated: false,
                    bundleIdentifier: correct.bundleIdentifier,
                    executableURL: expectedExecutable,
                    launched: nil
                ),
                expectedBundle: "org.vex.fixture.native-marker",
                expectedExecutable: expectedExecutable,
                verifyCode: { _ in true }
            )
        }
        expectRefusal(.build) {
            _ = try establishTargetProcess(
                correct,
                expectedBundle: "org.vex.fixture.native-marker",
                expectedExecutable: expectedExecutable,
                verifyCode: { _ in false }
            )
        }

        let stale = TargetProcess(pid: 42, launched: Date(timeIntervalSince1970: 1_766_000_001))
        precondition(!hasSameProcess(stale, owner))
        precondition(!hasSameProcess(TargetProcess(pid: 43, launched: launched), owner))
        precondition(hasSameOwner(42, owner.pid))
        precondition(!hasSameOwner(43, owner.pid))
        precondition(hasSameSession("session-1", "session-1"))
        precondition(!hasSameSession("session-2", "session-1"))
        print("macOS process identity gate tests passed")
    }

    private static func expectRefusal(
        _ expected: Refusal,
        _ operation: () throws -> Void
    ) {
        do {
            try operation()
            fatalError("Expected refusal \(expected.rawValue)")
        } catch let refusal as Refusal {
            precondition(refusal == expected)
        } catch {
            fatalError("Unexpected error: \(error)")
        }
    }
}
