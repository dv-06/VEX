const { randomBytes, createHash } = require("node:crypto");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { collectProbe } = require("./probe-transport");

const protectedRoot = "C:\\Program Files\\VEX Stage9 Qualification";
const binaryName = "VexFixtureWindowSurface.exe";
const binaryPin =
  "e0e4c7a91919ab6a9cad915f70617f1a9793e514bf561b87c91024077e119759";
const decimal = (value) =>
  typeof value === "string" &&
  /^[1-9][0-9]{0,19}$/.test(value) &&
  BigInt(value) <= 0xffffffffffffffffn;
const uint32 = (value) =>
  Number.isInteger(value) && value > 0 && value <= 0xffffffff;
const label = (value) =>
  typeof value === "string" && /^[a-z0-9_-]{1,64}$/.test(value);

function openPinnedReader() {
  if (
    process.platform !== "win32" ||
    fs.realpathSync.native(__dirname).toLowerCase() !==
      protectedRoot.toLowerCase() ||
    !process.env.SystemRoot
  )
    throw new Error("Protected Windows surface reader unavailable");

  const file = path.join(protectedRoot, binaryName);
  const info = fs.lstatSync(file);
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    info.size < 1 ||
    info.size > 4 * 1024 * 1024 ||
    fs.realpathSync.native(file).toLowerCase() !== file.toLowerCase() ||
    createHash("sha256").update(fs.readFileSync(file)).digest("hex") !==
      binaryPin
  )
    throw new Error("Window surface helper failed its pin");
  return spawn(file, [], {
    cwd: protectedRoot,
    env: { SystemRoot: process.env.SystemRoot },
    shell: false,
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
  });
}

// The trusted host must enroll these OS identities before constructing this
// one-shot reader. The injected factory is for offline tests only.
function createWindowSurfaceReader(
  { pid, creationFileTime, hwnd, windowsSession, monitor, x, y, width, height },
  openReader = openPinnedReader,
) {
  if (
    !uint32(pid) ||
    !decimal(creationFileTime) ||
    !decimal(hwnd) ||
    !uint32(windowsSession) ||
    !decimal(monitor) ||
    !Number.isInteger(x) ||
    Math.abs(x) > 65536 ||
    !Number.isInteger(y) ||
    Math.abs(y) > 65536 ||
    !Number.isInteger(width) ||
    width < 1 ||
    width > 1024 ||
    !Number.isInteger(height) ||
    height < 1 ||
    height > 768
  )
    throw new TypeError("Invalid fixture enrollment");
  let consumed = false;

  return async function readWindowSurface(ticket, signal) {
    if (consumed) throw new Error("Window surface ticket already consumed");
    if (
      !ticket ||
      !label(ticket.launch) ||
      !label(ticket.observationId) ||
      !Number.isSafeInteger(ticket.generation) ||
      ticket.generation < 1 ||
      !Number.isSafeInteger(ticket.captureSequence) ||
      ticket.captureSequence < 1
    )
      throw new TypeError("Invalid window surface ticket");
    const boundTicket = Object.freeze({
      launch: ticket.launch,
      observationId: ticket.observationId,
      generation: ticket.generation,
      captureSequence: ticket.captureSequence,
    });
    signal.throwIfAborted();
    consumed = true;
    const startedAt = performance.now();
    let phase = "helper-startup";
    const nonce = randomBytes(16).toString("hex");
    const request = Buffer.from(
      `${nonce} ${pid} ${creationFileTime} ${hwnd} ${windowsSession} ${monitor} ${x} ${y} ${width} ${height}\n`,
      "ascii",
    );
    const deadline = AbortSignal.timeout(500);
    let timeoutPhase;
    deadline.addEventListener(
      "abort",
      () => {
        timeoutPhase = phase;
      },
      { once: true },
    );
    const frame = await collectProbe(
      openReader(),
      AbortSignal.any([signal, deadline]),
      {
        request,
        canonical: true,
        onProgress: (nextPhase) => {
          phase = nextPhase;
        },
      },
    );
    signal.throwIfAborted();
    const elapsedMs = Math.floor(performance.now() - startedAt);
    if (deadline.aborted)
      throw new Error(
        `Window surface helper timed out at ${timeoutPhase || phase} after ${elapsedMs} ms`,
      );
    if (
      !frame ||
      Object.keys(frame).length !== 10 ||
      frame.source !== "window-surface" ||
      frame.nonce !== nonce ||
      frame.pid !== pid ||
      frame.creationFileTime !== creationFileTime ||
      frame.hwnd !== hwnd ||
      frame.windowsSession !== windowsSession ||
      frame.width !== width ||
      frame.height !== height ||
      !decimal(frame.captureQpc100ns) ||
      typeof frame.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(frame.sha256)
    )
      throw new Error(`Window surface evidence refused after ${phase}`);

    // Consumers must keep this out of the composed-display verifier.
    return Object.freeze({
      ticket: boundTicket,
      surface: Object.freeze(frame),
    });
  };
}

module.exports = { createWindowSurfaceReader };

async function runSurfaceCommand(
  args,
  readFactory = createWindowSurfaceReader,
) {
  if (
    args.length !== 11 ||
    args[0] !== "--fixture-surface-v1" ||
    !/^[1-9][0-9]{0,9}$/.test(args[1]) ||
    !/^[1-9][0-9]{0,9}$/.test(args[4]) ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(args[10]) ||
    !decimal(args[5]) ||
    !args.slice(6, 10).every((field) => /^-?(?:0|[1-9][0-9]{0,5})$/.test(field))
  )
    throw new TypeError("Invalid fixture surface invocation");
  const [
    ,
    pid,
    creationFileTime,
    hwnd,
    windowsSession,
    monitor,
    x,
    y,
    width,
    height,
    observation,
  ] = args;
  const read = readFactory({
    pid: Number(pid),
    creationFileTime,
    hwnd,
    windowsSession: Number(windowsSession),
    monitor,
    x: Number(x),
    y: Number(y),
    width: Number(width),
    height: Number(height),
  });
  return read(
    {
      launch: "launch-" + observation,
      observationId: "observation-" + observation,
      generation: 1,
      captureSequence: 1,
    },
    new AbortController().signal,
  );
}

module.exports.runSurfaceCommand = runSurfaceCommand;

// A bare import or invocation has no effect. The reviewed collector alone
// supplies enrolled values via this fixed command shape.
if (require.main === module && process.argv.length > 2) {
  runSurfaceCommand(process.argv.slice(2))
    .then((result) => process.stdout.write(JSON.stringify(result) + "\n"))
    .catch((error) => {
      process.stderr.write(error.message + "\n");
      process.exitCode = 1;
    });
}
