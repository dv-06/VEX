const { isDeepStrictEqual, types } = require("node:util");
const {
  prepareFixtureAction,
  validateFixtureIdentity,
  validateFixtureRequest,
} = require("../agent/native-fixture-contract");

const MAX_CAPTURE_AGE_US = 500_000;

function reject(reason) {
  return Object.freeze({ ok: false, reason });
}

// Read only own data properties. Provider accessors and proxies never run.
function record(value, ...fields) {
  if (!value || typeof value !== "object" || types.isProxy(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  if (Reflect.ownKeys(value).length !== fields.length) return null;
  const copy = Object.create(null);
  for (const field of fields) {
    const descriptor = Object.getOwnPropertyDescriptor(value, field);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value"))
      return null;
    copy[field] = descriptor.value;
  }
  return copy;
}

function counter(value, min = 0) {
  return Number.isSafeInteger(value) && !Object.is(value, -0) && value >= min;
}

function displayId(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 64 &&
    !/[^a-zA-Z0-9_-]/.test(value)
  );
}

// Scope is supplied by a trusted host, independently of the provider payload.
// All times use the same host monotonic clock in integer microseconds.
// matchCount must cover the complete exact-ID search in the foreground window.
// This boundary accepts data only and owns no reader or delivery capability.
function preflightNativeFixture(request, observation, trustedScope) {
  try {
    request = validateFixtureRequest(request);
  } catch {
    return reject("invalid_request");
  }

  const scope = record(
    trustedScope,
    "identity", "displayId", "adapterGeneration", "afterSequence",
    "notBeforeUs", "nowUs",
  );
  if (
    !scope ||
    !displayId(scope.displayId) ||
    !counter(scope.adapterGeneration, 1) ||
    !counter(scope.afterSequence) ||
    !counter(scope.notBeforeUs) ||
    !counter(scope.nowUs, scope.notBeforeUs)
  )
    return reject("invalid_scope");

  let identity;
  try {
    identity = validateFixtureIdentity(scope.identity);
  } catch {
    return reject("invalid_scope");
  }

  const sample = record(
    observation,
    "identity", "baseline", "displayId", "complete", "foreground",
    "matchCount", "enabled", "visible",
  );
  if (!sample || sample.complete !== true || !counter(sample.matchCount))
    return reject("incomplete_observation");
  if (sample.matchCount === 0) return reject("missing_control");
  if (sample.matchCount !== 1) return reject("ambiguous_control");
  if (sample.enabled !== true || sample.visible !== true)
    return reject("ineligible_control");
  if (sample.foreground !== true || sample.displayId !== scope.displayId)
    return reject("scope_changed");

  let prepared;
  try {
    prepared = prepareFixtureAction({
      request,
      identity: sample.identity,
      observation: sample.baseline,
    });
  } catch {
    return reject("invalid_observation");
  }

  if (!isDeepStrictEqual(prepared.identity, identity))
    return reject("identity_changed");

  const baseline = prepared.baseline;
  if (
    baseline.adapterGeneration !== scope.adapterGeneration ||
    baseline.captureSequence <= scope.afterSequence ||
    baseline.captureStartUs < scope.notBeforeUs ||
    baseline.captureEndUs > scope.nowUs ||
    scope.nowUs - baseline.captureStartUs > MAX_CAPTURE_AGE_US
  )
    return reject("stale_observation");

  return Object.freeze({ ok: true, displayId: scope.displayId, prepared });
}

// Readback is a separate provider response. It must have been captured
// after settlement, within the same enrolled scope and observation generation.
function verifyNativeFixtureReadback(before, observation, trustedScope, settledUs) {
  const sample = record(
    observation,
    "identity", "baseline", "displayId", "complete", "foreground",
    "matchCount", "enabled", "visible",
  );
  const state = sample && record(
    sample.baseline,
    "observationId", "adapterGeneration", "captureSequence", "captureStartUs",
    "captureEndUs", "sessionId", "status", "marker", "count",
  );
  if (!state || !counter(settledUs) || settledUs < before.prepared.baseline.captureEndUs)
    return "unresolved";
  const expected = before.prepared.expected;
  if (
    state.status !== expected.status ||
    state.marker !== expected.marker ||
    state.count !== expected.count ||
    sample.enabled !== false
  )
    return "unresolved";

  // Reuse the same strict scope, completeness and freshness checks while
  // validating the actual terminal state separately above.
  const scope = record(
    trustedScope,
    "identity", "displayId", "adapterGeneration", "afterSequence",
    "notBeforeUs", "nowUs",
  );
  if (
    !scope ||
    scope.displayId !== before.displayId ||
    scope.adapterGeneration !== before.prepared.baseline.adapterGeneration
  )
    return "unresolved";
  const checked = preflightNativeFixture(before.prepared.request, {
    ...sample,
    enabled: true,
    baseline: { ...state, status: before.prepared.baseline.status, count: 0 },
  }, {
    ...scope,
    afterSequence: Math.max(scope.afterSequence, before.prepared.baseline.captureSequence),
    notBeforeUs: Math.max(scope.notBeforeUs, settledUs),
  });
  return checked.ok &&
    isDeepStrictEqual(checked.prepared.identity, before.prepared.identity) &&
    checked.prepared.baseline.observationId !== before.prepared.baseline.observationId
    ? "verified"
    : "unresolved";
}

module.exports = {
  MAX_CAPTURE_AGE_US,
  preflightNativeFixture,
  verifyNativeFixtureReadback,
};
