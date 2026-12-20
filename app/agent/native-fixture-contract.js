const { types } = require("node:util");

const VERSION = 1;
const ACTION = "record_test_marker";
const FIXTURE_ID = Object.freeze({ TEST_MARKER: "vex-native-test-marker" });
const TARGET = Object.freeze({
  automationId: "vex.native-fixture.record-test-marker",
  accessibleName: "Record test marker",
  role: "Button",
});
const BUILDS = Object.freeze({
  darwin: Object.freeze({
    buildId: "vex-native-test-marker-macos-v1",
    executableId: "VexNativeTestFixture",
  }),
  win32: Object.freeze({
    buildId: "vex-native-test-marker-windows-v1",
    executableId: "VexNativeTestFixture.exe",
  }),
});

function invalid(field) {
  throw new TypeError(`Invalid native fixture contract: ${field}`);
}

// Snapshot own data properties without invoking getters or proxy traps.
function data(value, required, optional = []) {
  if (!value || typeof value !== "object" || types.isProxy(value))
    invalid("expected a plain record");
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null)
    invalid("expected a plain record");
  const result = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (!required.includes(key) && !optional.includes(key))
      invalid("unknown field");
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor.enumerable || !Object.hasOwn(descriptor, "value"))
      invalid("expected enumerable data fields");
    result[key] = descriptor.value;
  }
  for (const key of required) {
    if (!Object.hasOwn(result, key)) invalid(key);
  }
  return result;
}

function fixed(value, expected, field) {
  if (value !== expected) invalid(field);
}

function id(value, field, maxLength = 64) {
  if (
    typeof value !== "string" ||
    value.length < 8 ||
    value.length > maxLength ||
    !/^[a-z]/.test(value) ||
    /[^a-z0-9_-]/.test(value)
  )
    invalid(field);
  return value;
}

function integer(value, field, min, max = Number.MAX_SAFE_INTEGER) {
  if (
    !Number.isSafeInteger(value) ||
    Object.is(value, -0) ||
    value < min ||
    value > max
  )
    invalid(field);
  return value;
}

function distinct(...ids) {
  if (new Set(ids).size !== ids.length) invalid("duplicate identifiers");
}

function validateFixtureRequest(input) {
  const request = data(input, ["version", "action", "fixtureId", "requestId"], [
    "correlationId",
  ]);
  fixed(request.version, VERSION, "version");
  fixed(request.action, ACTION, "action");
  fixed(request.fixtureId, FIXTURE_ID.TEST_MARKER, "fixtureId");
  const requestId = id(request.requestId, "requestId");
  const diagnostic = {};
  if (Object.hasOwn(request, "correlationId")) {
    diagnostic.correlationId = id(request.correlationId, "correlationId", 32);
    distinct(requestId, diagnostic.correlationId);
  }
  return Object.freeze({
    version: VERSION,
    action: ACTION,
    fixtureId: FIXTURE_ID.TEST_MARKER,
    requestId,
    ...diagnostic,
  });
}

function validateFixtureIdentity(input) {
  const identity = data(input, [
    "platform",
    "buildId",
    "executableId",
    "process",
    "window",
    "sessionId",
    "automationId",
    "accessibleName",
    "role",
  ]);
  const { platform } = identity;
  if (platform !== "darwin" && platform !== "win32") invalid("platform");
  const build = BUILDS[platform];
  fixed(identity.buildId, build.buildId, "buildId");
  fixed(identity.executableId, build.executableId, "executableId");
  for (const key of Object.keys(TARGET)) fixed(identity[key], TARGET[key], key);

  const process = data(identity.process, ["pid", "instanceId"]);
  const window = data(identity.window, ["instanceId"]);
  const processId = id(process.instanceId, "process.instanceId");
  const windowId = id(window.instanceId, "window.instanceId");
  const sessionId = id(identity.sessionId, "sessionId");
  distinct(processId, windowId, sessionId);

  return Object.freeze({
    platform,
    ...build,
    process: Object.freeze({
      pid: integer(process.pid, "process.pid", 1, 0xffffffff),
      instanceId: processId,
    }),
    window: Object.freeze({ instanceId: windowId }),
    sessionId,
    ...TARGET,
  });
}

function validateBaselineObservation(input) {
  const observation = data(input, [
    "observationId",
    "adapterGeneration",
    "captureSequence",
    "captureStartUs",
    "captureEndUs",
    "sessionId",
    "status",
    "marker",
    "count",
  ]);
  const observationId = id(observation.observationId, "observationId");
  const sessionId = id(observation.sessionId, "sessionId");
  distinct(observationId, sessionId);
  const marker = id(observation.marker, "marker", 32);
  integer(observation.count, "baseline count", 0, 0);
  const status = `Ready · ${marker} · 0`;
  fixed(observation.status, status, "baseline status");
  const captureStartUs = integer(observation.captureStartUs, "captureStartUs", 0);
  return Object.freeze({
    observationId,
    adapterGeneration: integer(
      observation.adapterGeneration,
      "adapterGeneration",
      1,
    ),
    captureSequence: integer(observation.captureSequence, "captureSequence", 1),
    captureStartUs,
    captureEndUs: integer(observation.captureEndUs, "captureEndUs", captureStartUs),
    sessionId,
    status,
    marker,
    count: 0,
  });
}

// These shapes describe future boundaries. Builders confer no authority.
// Process and window instance IDs are diagnostic references. The future
// adapter must attest them against live OS identities outside these records.
/**
 * @typedef {ReturnType<typeof validateFixtureRequest>} FixtureRequest
 * @typedef {ReturnType<typeof validateFixtureIdentity>} FixtureIdentity
 * @typedef {ReturnType<typeof validateBaselineObservation>} BaselineObservation
 * @typedef {Readonly<{identity: FixtureIdentity, observation: BaselineObservation}>} ReadOnlyObservation
 * @typedef {ReturnType<typeof prepareFixtureAction>} PreparedAction
 * @typedef {Readonly<{attemptId: string, prepared: PreparedAction}>} ApprovalRequest
 * @typedef {Readonly<{attemptId: string, approvalId: string}>} ApprovalGrantReference
 * @typedef {Readonly<{attemptId: string, approvalId: string, committedAtMs: number}>} DurableIntentReference
 * @typedef {Readonly<{attemptId: string, delivery: "not_started" | "reported" | "unknown"}>} ActivationReceipt
 * @typedef {Readonly<{
 *   attemptId: string, identity: FixtureIdentity, observationId: string,
 *   adapterGeneration: number, captureSequence: number, captureStartUs: number,
 *   captureEndUs: number, status: string, marker: string, count: number
 * }>} IndependentReadback
 */
function prepareFixtureAction(input) {
  const prepared = data(input, ["request", "identity", "observation"]);
  const request = validateFixtureRequest(prepared.request);
  const identity = validateFixtureIdentity(prepared.identity);
  const observation = validateBaselineObservation(prepared.observation);
  fixed(observation.sessionId, identity.sessionId, "observation session");
  distinct(
    request.requestId,
    ...(request.correlationId === undefined ? [] : [request.correlationId]),
    identity.process.instanceId,
    identity.window.instanceId,
    identity.sessionId,
    observation.observationId,
  );
  return Object.freeze({
    version: VERSION,
    action: ACTION,
    request,
    identity,
    baseline: observation,
    args: Object.freeze({ marker: observation.marker }),
    expected: Object.freeze({
      status: `Recorded · ${observation.marker} · 1`,
      marker: observation.marker,
      count: 1,
    }),
  });
}

module.exports = Object.freeze({
  VERSION,
  ACTION,
  FIXTURE_ID,
  TARGET,
  BUILDS,
  validateFixtureRequest,
  validateFixtureIdentity,
  validateBaselineObservation,
  prepareFixtureAction,
});
