const { spawn } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { collectProbe } = require("../test/fixtures/native-m3/probe-transport");

const names = {
  darwin: ["VexFixtureAXProbe", "VexNativeTestFixture", 40],
  win32: ["VexFixtureUiaProbe.exe", "VexNativeTestFixture.exe", 64],
};
const macEvidenceFields = [
  "pid",
  "launchedAt",
  "session",
  "status",
  "marker",
  "count",
  "matchCount",
  "windowMatchCount",
  "windowID",
  "windowBounds",
  "displayUUID",
  "surfaceSource",
  "surfaceWidth",
  "surfaceHeight",
  "surfaceSHA256",
  "accessWindowMatchedTwice",
  "targetMatchedTwice",
  "elapsedUs",
];

function validMacEvidence(evidence) {
  if (
    !evidence ||
    typeof evidence !== "object" ||
    Array.isArray(evidence) ||
    Object.keys(evidence).sort().join() !== [...macEvidenceFields].sort().join()
  )
    return false;
  const bounds = evidence.windowBounds;
  return (
    Number.isInteger(evidence.pid) &&
    evidence.pid > 0 &&
    Number.isFinite(evidence.launchedAt) &&
    /^session-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(
      evidence.session,
    ) &&
    /^marker-[a-f0-9]{24}$/.test(evidence.marker) &&
    evidence.status === `Ready · ${evidence.marker} · 0` &&
    evidence.count === 0 &&
    evidence.matchCount === 1 &&
    evidence.windowMatchCount === 1 &&
    Number.isInteger(evidence.windowID) &&
    evidence.windowID > 0 &&
    bounds &&
    typeof bounds === "object" &&
    !Array.isArray(bounds) &&
    Object.keys(bounds).sort().join() === "height,width,x,y" &&
    [bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) &&
    Math.abs(bounds.x) <= 65536 &&
    Math.abs(bounds.y) <= 65536 &&
    bounds.width > 0 &&
    bounds.width <= 1024 &&
    bounds.height > 0 &&
    bounds.height <= 768 &&
    /^[A-Fa-f0-9]{8}(?:-[A-Fa-f0-9]{4}){3}-[A-Fa-f0-9]{12}$/.test(
      evidence.displayUUID,
    ) &&
    evidence.surfaceSource === "fixture-window" &&
    Number.isInteger(evidence.surfaceWidth) &&
    evidence.surfaceWidth > 0 &&
    evidence.surfaceWidth <= 1024 &&
    Number.isInteger(evidence.surfaceHeight) &&
    evidence.surfaceHeight > 0 &&
    evidence.surfaceHeight <= 768 &&
    /^[a-f0-9]{64}$/.test(evidence.surfaceSHA256) &&
    evidence.accessWindowMatchedTwice === true &&
    evidence.targetMatchedTwice === true &&
    Number.isSafeInteger(evidence.elapsedUs) &&
    evidence.elapsedUs > 0 &&
    evidence.elapsedUs <= 500_000
  );
}

function resolvePinnedProbe(probe, pin, expectedName) {
  try {
    const info = fs.lstatSync(probe);
    const resolved = fs.realpathSync.native(probe);
    const sha256 = createHash("sha256")
      .update(fs.readFileSync(probe))
      .digest("hex");
    if (
      !path.isAbsolute(probe) ||
      path.basename(probe) !== expectedName ||
      !info.isFile() ||
      info.isSymbolicLink() ||
      info.size < 1 ||
      info.size > 16 * 1024 * 1024 ||
      (info.mode & 0o111) === 0 ||
      path.basename(resolved) !== expectedName ||
      !/^[a-fA-F0-9]{64}$/.test(pin) ||
      sha256 !== pin.toLowerCase()
    )
      return null;
    return { path: resolved, sha256 };
  } catch {
    return null;
  }
}

async function main() {
  const platform = process.platform;
  const [probe, probePin, fixture, fixturePin, ...extra] =
    process.argv.slice(2);
  const expected = names[platform];
  const pinnedProbe = resolvePinnedProbe(probe, probePin, expected?.[0]);
  if (
    !expected ||
    extra.length ||
    !pinnedProbe ||
    !fixture ||
    !path.isAbsolute(fixture) ||
    path.basename(fixture) !== expected[1] ||
    !fixturePin ||
    fixturePin.length !== expected[2] ||
    /[^a-fA-F0-9]/.test(fixturePin)
  )
    throw Error(
      "Expected a SHA-256-pinned probe and an absolute fixture executable with its build pin.",
    );

  // These are operator-built binaries in the disposable qualification host.
  // The runner never launches the fixture or grants native permissions.
  const requestId = randomUUID();
  const observationId = randomUUID();
  const captureStartUs = Number(process.hrtime.bigint() / 1000n);
  const signal = AbortSignal.timeout(2000);
  const child = spawn(pinnedProbe.path, [fixture, fixturePin], {
    env: platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {},
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const errorChunks = [];
  let errorBytes = 0;
  let errorOverflow = false;
  child.stderr.on("data", (chunk) => {
    const bytes = Buffer.from(chunk);
    if (errorBytes + bytes.length > 1024) {
      errorOverflow = true;
      return;
    }
    errorBytes += bytes.length;
    errorChunks.push(bytes);
  });
  const evidence = await collectProbe(child, signal);
  const captureEndUs = Number(process.hrtime.bigint() / 1000n);
  if (!evidence) {
    let detail = "";
    if (!errorOverflow) {
      try {
        detail = new TextDecoder("utf-8", { fatal: true })
          .decode(Buffer.concat(errorChunks))
          .trim();
      } catch {
        detail = "";
      }
    }
    throw Error(
      detail ||
        "Probe refused, exceeded its deadline, or failed to close cleanly.",
    );
  }
  if (captureEndUs - captureStartUs > 500_000)
    throw Error("Probe evidence exceeded the 500 ms host capture window.");
  if (platform === "darwin" && !validMacEvidence(evidence))
    throw Error(
      "macOS probe evidence did not match the strict fixture contract.",
    );
  process.stdout.write(
    JSON.stringify({
      qualified: false,
      requestId,
      observationId,
      probeSHA256: pinnedProbe.sha256,
      fixturePin: fixturePin.toLowerCase(),
      adapterGeneration: 1,
      captureSequence: 1,
      platform,
      captureStartUs,
      captureEndUs,
      evidence,
    }) + "\n",
  );
}

module.exports = { resolvePinnedProbe, validMacEvidence };

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(error.message + "\n");
    process.exitCode = 1;
  });
}
