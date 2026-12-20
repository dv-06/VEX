const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { collectProbe } = require("./probe-transport");

const names = {
  darwin: ["VexFixtureAXProbe", "VexNativeTestFixture", 40],
  win32: ["VexFixtureUiaProbe.exe", "VexNativeTestFixture.exe", 64],
};

async function main() {
  const platform = process.platform;
  const [probe, fixture, pin, ...extra] = process.argv.slice(2);
  const expected = names[platform];
  if (
    !expected || extra.length ||
    !probe || !path.isAbsolute(probe) || path.basename(probe) !== expected[0] ||
    !fixture || !path.isAbsolute(fixture) || path.basename(fixture) !== expected[1] ||
    !pin || pin.length !== expected[2] || /[^a-fA-F0-9]/.test(pin)
  )
    throw Error("Expected absolute probe path, absolute fixture executable path and build pin.");

  // These are operator-built binaries in the disposable qualification host.
  // The runner never launches the fixture or grants native permissions.
  const requestId = randomUUID();
  const captureStartUs = Number(process.hrtime.bigint() / 1000n);
  const signal = AbortSignal.timeout(2000);
  const child = spawn(probe, [fixture, pin], {
    env: platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {},
    shell: false,
    stdio: ["ignore", "pipe", "ignore"],
    windowsHide: true,
  });
  const evidence = await collectProbe(child, signal);
  const captureEndUs = Number(process.hrtime.bigint() / 1000n);
  if (!evidence) throw Error("Probe refused, exceeded its deadline, or failed to close cleanly.");
  if (captureEndUs - captureStartUs > 500_000)
    throw Error("Probe evidence exceeded the 500 ms host capture window.");
  process.stdout.write(JSON.stringify({
    qualified: false, requestId, platform, captureStartUs, captureEndUs, evidence,
  }) + "\n");
}

main().catch((error) => {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
});
