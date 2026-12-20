const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual, types } = require("node:util");
const {
  ACTION,
  FIXTURE_ID,
  VERSION,
  validateFixtureIdentity,
} = require("../../../app/agent/native-fixture-contract");
const {
  MAX_CAPTURE_AGE_US,
  preflightNativeFixture,
} = require("../../../app/controls/native-fixture-preflight");

const refuse = (reason) => Object.freeze({ ok: false, reason });
const timestamp = (value) => Number.isSafeInteger(value) && value >= 0;

// The host supplies these samples from its independent visible-state reader.
// The probe must never be used as the source of either sample.
function readVisibleState(input) {
  const fields = [
    "identity",
    "displayId",
    "capturedUs",
    "foreground",
    "visible",
    "unoccluded",
    "status",
    "sessionId",
    "marker",
    "count",
  ];
  if (!input || typeof input !== "object" || types.isProxy(input)) return null;
  const prototype = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) return null;
  if (Reflect.ownKeys(input).length !== fields.length) return null;
  const sample = Object.create(null);
  for (const field of fields) {
    const descriptor = Object.getOwnPropertyDescriptor(input, field);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value"))
      return null;
    sample[field] = descriptor.value;
  }
  try {
    sample.identity = validateFixtureIdentity(sample.identity);
  } catch {
    return null;
  }
  return sample;
}

// One instance belongs to one independently enrolled launch. The host must
// create a new session when the process, window, display or generation changes.
function createDiagnosticSession({
  identity,
  displayId,
  generation,
  readVisible,
  readProbe,
  nowUs = () => Number(process.hrtime.bigint() / 1000n),
}) {
  identity = validateFixtureIdentity(identity);
  if (
    !Number.isSafeInteger(generation) ||
    generation < 1 ||
    typeof displayId !== "string" ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(displayId)
  )
    throw new TypeError("Invalid diagnostic enrollment");

  const launch = randomUUID();
  let sequence = 0;
  let pending = false;
  let retired = false;

  function matchesScope(sample) {
    return (
      sample &&
      isDeepStrictEqual(sample.identity, identity) &&
      sample.displayId === displayId &&
      sample.sessionId === identity.sessionId &&
      sample.foreground === true &&
      sample.visible === true &&
      sample.unoccluded === true
    );
  }

  return Object.freeze({
    // Retirement is permanent. It does not release or cancel an owned reader.
    retire() {
      retired = true;
    },
    async observe(signal) {
      if (pending) return refuse("reader_pending");
      if (retired) return refuse("launch_retired");
      if (signal.aborted) return refuse("cancelled");
      if (sequence === Number.MAX_SAFE_INTEGER)
        return refuse("sequence_exhausted");

      pending = true;
      const captureSequence = ++sequence;
      const ticket = Object.freeze({
        launch,
        generation,
        captureSequence,
        observationId: "observation-" + randomUUID(),
      });
      const request = {
        action: ACTION,
        fixtureId: FIXTURE_ID.TEST_MARKER,
        version: VERSION,
        requestId: "request-" + randomUUID(),
      };

      try {
        const issuedUs = nowUs();
        const before = readVisibleState(
          await readVisible(signal, ticket, "before"),
        );
        if (signal.aborted || retired) return refuse("observation_invalidated");
        if (!matchesScope(before)) return refuse("independent_scope");
        const probeStartUs = nowUs();
        if (
          !timestamp(issuedUs) ||
          !timestamp(before.capturedUs) ||
          !timestamp(probeStartUs) ||
          before.capturedUs < issuedUs ||
          before.capturedUs > probeStartUs ||
          probeStartUs - issuedUs > MAX_CAPTURE_AGE_US
        )
          return refuse("independent_freshness");

        // The reader contract requires settlement only after owned child close.
        const observation = await readProbe(ticket, signal);
        if (signal.aborted || retired) return refuse("observation_invalidated");
        const after = readVisibleState(
          await readVisible(signal, ticket, "after"),
        );
        if (signal.aborted || retired) return refuse("observation_invalidated");
        if (!matchesScope(after)) return refuse("independent_scope");
        const completedUs = nowUs();
        if (
          !timestamp(completedUs) ||
          !timestamp(after.capturedUs) ||
          after.capturedUs > completedUs ||
          after.capturedUs < before.capturedUs ||
          completedUs - issuedUs > MAX_CAPTURE_AGE_US
        )
          return refuse("independent_freshness");

        const check = preflightNativeFixture(request, observation, {
          identity,
          displayId,
          adapterGeneration: generation,
          afterSequence: captureSequence - 1,
          notBeforeUs: probeStartUs,
          nowUs: after.capturedUs,
        });
        if (!check.ok) return check;
        const baseline = check.prepared.baseline;
        if (
          baseline.captureSequence !== captureSequence ||
          baseline.observationId !== ticket.observationId
        )
          return refuse("observation_ticket");
        for (const sample of [before, after]) {
          if (
            sample.status !== baseline.status ||
            sample.marker !== baseline.marker ||
            sample.count !== baseline.count
          )
            return refuse("independent_baseline");
        }

        // There is no delivery or effectful route. Loaded-image evidence is
        // reviewed separately and this comparison grants no qualification.
        return Object.freeze({ ok: true, qualified: false, ticket, baseline });
      } catch {
        return refuse("reader_failed");
      } finally {
        pending = false;
      }
    },
  });
}

module.exports = { createDiagnosticSession };
