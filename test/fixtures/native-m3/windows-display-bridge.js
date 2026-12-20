const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const {
  validateFixtureIdentity,
} = require("../../../app/agent/native-fixture-contract");
const {
  MAX_CAPTURE_AGE_US,
} = require("../../../app/controls/native-fixture-preflight");
const { collectProbe } = require("./probe-transport");

const MAX_WIDTH = 1024;
const MAX_HEIGHT = 768;
const MAX_BYTES = MAX_WIDTH * MAX_HEIGHT * 4;
const integer = (value, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(value) &&
  !Object.is(value, -0) &&
  value >= min &&
  value <= max;
const label = (value) =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
const decimalId = (value) =>
  typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value);
const exact = (value, fields) =>
  value !== null &&
  typeof value === "object" &&
  Object.keys(value).length === fields.length &&
  fields.every((field) => Object.hasOwn(value, field));

function rectangle(value, maxWidth, maxHeight) {
  if (
    !exact(value, ["x", "y", "width", "height"]) ||
    !integer(value.x, -2147483648, 2147483647) ||
    !integer(value.y, -2147483648, 2147483647) ||
    !integer(value.width, 1, maxWidth) ||
    !integer(value.height, 1, maxHeight)
  )
    throw new TypeError("Invalid display rectangle");
  return Object.freeze({
    x: value.x,
    y: value.y,
    width: value.width,
    height: value.height,
  });
}

function windowScope(value) {
  if (
    !exact(value, [
      "pid",
      "hwnd",
      "creationFileTime",
      "windowInstanceId",
      "diskImageSha256",
      "windowsSession",
      "displayId",
      "display",
      "bounds",
    ]) ||
    !integer(value.pid, 1, 0xffffffff) ||
    !decimalId(value.hwnd) ||
    !decimalId(value.creationFileTime) ||
    !label(value.windowInstanceId) ||
    typeof value.diskImageSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.diskImageSha256) ||
    !integer(value.windowsSession, 1, 0xffffffff) ||
    !label(value.displayId)
  )
    throw new TypeError("Invalid window scope");
  const display = rectangle(value.display, 16384, 16384);
  const bounds = rectangle(value.bounds, MAX_WIDTH, MAX_HEIGHT);
  if (
    bounds.x < display.x ||
    bounds.y < display.y ||
    bounds.x + bounds.width > display.x + display.width ||
    bounds.y + bounds.height > display.y + display.height
  )
    throw new TypeError("Fixture bounds leave the enrolled display");
  return Object.freeze({ ...value, display, bounds });
}

function visibleWindow(value, scope) {
  if (
    !exact(value, ["scope", "foreground", "visible", "minimized", "cloaked"]) ||
    value.foreground !== true ||
    value.visible !== true ||
    value.minimized !== false ||
    value.cloaked !== false
  )
    return false;
  return isDeepStrictEqual(windowScope(value.scope), scope);
}

function validVisual(value, sessionId) {
  if (
    !exact(value, ["sessionId", "marker", "status", "count", "unoccluded"]) ||
    typeof value.marker !== "string" ||
    !/^marker-[a-f0-9]{24}$/.test(value.marker)
  )
    return false;
  return (
    value.sessionId === sessionId &&
    Object.is(value.count, 0) &&
    value.status === `Ready · ${value.marker} · 0` &&
    value.unoccluded === true
  );
}

// Offline protocol only. The trusted host enrolls a fixed fixture via independent
// process/window queries and supplies an owned reader factory. This module has
// no spawn, native API, caller-supplied executable, or input path.
function createWindowsDisplayBridge({
  identity,
  scope,
  openReader,
  nowUs = () => Number(process.hrtime.bigint() / 1000n),
  timeoutMs = 200,
}) {
  identity = validateFixtureIdentity(identity);
  scope = windowScope(scope);
  if (
    identity.platform !== "win32" ||
    identity.process.pid !== scope.pid ||
    identity.window.instanceId !== scope.windowInstanceId ||
    typeof openReader !== "function" ||
    !integer(timeoutMs, 1, 500)
  )
    throw new TypeError("Invalid Windows display enrollment");

  let pending = false;
  let lastCaptureUs = -1;
  let lastFrame = 0;
  let launch;
  let generation;
  let sequence = 0;
  let beforeClosed = false;
  let observationId;

  return Object.freeze({
    async capture(ticket, phase, signal) {
      if (pending) throw new Error("reader_pending");
      if (signal.aborted) throw new Error("cancelled");
      if (
        !exact(ticket, [
          "launch",
          "generation",
          "captureSequence",
          "observationId",
        ]) ||
        !label(ticket.launch) ||
        !label(ticket.observationId) ||
        !integer(ticket.generation, 1) ||
        !integer(ticket.captureSequence, 1)
      )
        throw new Error("invalid_ticket");
      if (
        launch !== undefined &&
        (ticket.launch !== launch || ticket.generation !== generation)
      )
        throw new Error("launch_changed");
      if (phase === "before" && ticket.captureSequence > sequence) {
        launch = ticket.launch;
        generation = ticket.generation;
        sequence = ticket.captureSequence;
        observationId = ticket.observationId;
        beforeClosed = false;
      } else if (
        phase === "after" &&
        ticket.captureSequence === sequence &&
        ticket.observationId === observationId &&
        beforeClosed
      ) {
        beforeClosed = false;
      } else {
        throw new Error("capture_replay");
      }

      pending = true;
      try {
        const startedUs = nowUs();
        if (!integer(startedUs)) throw new Error("invalid_clock");
        const deadline = AbortSignal.timeout(timeoutMs);
        const cancel = AbortSignal.any([signal, deadline]);
        const request = Object.freeze({
          version: 1,
          captureId: randomUUID(),
          scope,
          phase,
          launch,
          generation,
          sequence,
          observationId: ticket.observationId,
          maxWidth: MAX_WIDTH,
          maxHeight: MAX_HEIGHT,
          maxBytes: MAX_BYTES,
        });
        // The pinned factory takes no target or arguments. Attach lifecycle
        // handlers before sending this one bounded request over stdin.
        const frame = await collectProbe(openReader(), cancel, {
          canonical: true,
          request: Buffer.from(JSON.stringify(request) + "\n", "utf8"),
        });
        if (signal.aborted) throw new Error("cancelled");
        if (deadline.aborted) throw new Error("capture_timeout");
        if (!frame) throw new Error("reader_refused");
        if (
          !exact(frame, [
            "version",
            "captureId",
            "sequence",
            "observationId",
            "capturedUs",
            "frameSequence",
            "before",
            "after",
            "crop",
            "visual",
          ]) ||
          frame.version !== 1 ||
          frame.captureId !== request.captureId ||
          frame.sequence !== sequence ||
          frame.observationId !== request.observationId
        )
          throw new Error("frame_binding");

        const completedUs = nowUs();
        if (
          !integer(completedUs, startedUs) ||
          !integer(frame.capturedUs, startedUs, completedUs) ||
          frame.capturedUs <= lastCaptureUs ||
          !integer(frame.frameSequence, lastFrame + 1) ||
          completedUs - startedUs > MAX_CAPTURE_AGE_US
        )
          throw new Error("stale_frame");

        if (
          !visibleWindow(frame.before, scope) ||
          !visibleWindow(frame.after, scope)
        )
          throw new Error("window_scope");
        const crop = frame.crop;
        if (
          !exact(crop, ["source", "width", "height", "byteLength", "sha256"]) ||
          crop.source !== "composited-display" ||
          crop.width !== scope.bounds.width ||
          crop.height !== scope.bounds.height ||
          crop.byteLength !== crop.width * crop.height * 4 ||
          crop.byteLength > MAX_BYTES ||
          typeof crop.sha256 !== "string" ||
          !/^[a-f0-9]{64}$/.test(crop.sha256)
        )
          throw new Error("invalid_crop");
        if (!validVisual(frame.visual, identity.sessionId))
          throw new Error("visual_state");

        lastCaptureUs = frame.capturedUs;
        lastFrame = frame.frameSequence;
        beforeClosed = phase === "before";
        return Object.freeze({
          captured: Object.freeze({
            frameSequence: lastFrame,
            scope,
            captureId: request.captureId,
            crop: Object.freeze(crop),
          }),
          // Only this sample feeds the independent comparison. The bridge
          // does not determine agreement with the probe or authorize anything.
          sample: Object.freeze({
            identity,
            displayId: scope.displayId,
            capturedUs: lastCaptureUs,
            foreground: true,
            visible: true,
            ...frame.visual,
          }),
        });
      } finally {
        pending = false;
      }
    },
  });
}

module.exports = { createWindowsDisplayBridge };
