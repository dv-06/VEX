"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { compileFunction } = require("node:vm");
const contract = require("../app/agent/native-fixture-contract");
const { preflightNativeFixture } = require("../app/controls/native-fixture-preflight");
const { Access, macAdapter } = require("../app/controls/platform");
const { createAdapter } = require("../app/controls/windows");

function fixture(platform = "darwin") {
  const request = {
    version: contract.VERSION,
    action: contract.ACTION,
    fixtureId: contract.FIXTURE_ID.TEST_MARKER,
    requestId: "request-1",
  };
  const identity = {
    platform,
    ...contract.BUILDS[platform],
    ...contract.TARGET,
    process: { pid: 100, instanceId: "process-1" },
    window: { instanceId: "window-01" },
    sessionId: "session-1",
  };
  const observation = {
    identity,
    baseline: {
      observationId: "observation-2",
      adapterGeneration: 3,
      captureSequence: 2,
      captureStartUs: 10,
      captureEndUs: 11,
      sessionId: identity.sessionId,
      status: "Ready · marker-01 · 0",
      marker: "marker-01",
      count: 0,
    },
    displayId: "display-1",
    complete: true,
    foreground: true,
    matchCount: 1,
    enabled: true,
    visible: true,
  };
  const scope = {
    identity: structuredClone(identity),
    displayId: "display-1",
    adapterGeneration: 3,
    afterSequence: 1,
    notBeforeUs: 9,
    nowUs: 12,
  };
  return { request, observation, scope };
}

function evaluate({ request, observation, scope }, preflight = preflightNativeFixture) {
  return preflight(request, observation, scope);
}

test("accepts exact fresh fixture evidence for both platform contracts", () => {
  for (const platform of ["darwin", "win32"]) {
    const result = evaluate(fixture(platform));
    assert.equal(result.ok, true);
    assert.equal(result.displayId, "display-1");
    assert.equal(result.prepared.identity.platform, platform);
    assert.equal(result.prepared.baseline.status, "Ready · marker-01 · 0");
    assert.equal(result.prepared.expected.status, "Recorded · marker-01 · 1");
  }
});

test("rejects fixture, binary, process instance, window and session substitutions", () => {
  for (const [edit, expected] of [
    [({ request }) => { request.fixtureId = "other"; }, "invalid_request"],
    [({ observation }) => { observation.identity.executableId = "other"; }, "invalid_observation"],
    [({ observation }) => { observation.identity.process.pid++; }, "identity_changed"],
    [({ observation }) => { observation.identity.process.instanceId = "process-2"; }, "identity_changed"],
    [({ observation }) => { delete observation.identity.process.instanceId; }, "invalid_observation"],
    [({ observation }) => { observation.identity.window.instanceId = "window-02"; }, "identity_changed"],
    [({ observation }) => { observation.baseline.sessionId = "session-2"; }, "invalid_observation"],
    [({ observation }) => {
      observation.identity.sessionId = "session-2";
      observation.baseline.sessionId = "session-2";
    }, "identity_changed"],
    [({ observation }) => { observation.identity = fixture("win32").observation.identity; }, "identity_changed"],
    [({ observation }) => { observation.identity.platform = "linux"; }, "invalid_observation"],
  ]) {
    const input = fixture();
    edit(input);
    assert.deepEqual(evaluate(input), { ok: false, reason: expected });
  }
});

test("rejects old and future captures, stale generations, repeated sequences and changed scope", () => {
  for (const [key, value] of [
    ["adapterGeneration", 2], ["captureSequence", 1], ["captureStartUs", 8], ["captureEndUs", 13],
  ]) {
    const input = fixture();
    input.observation.baseline[key] = value;
    assert.equal(evaluate(input).reason, "stale_observation");
  }
  const input = fixture();
  input.scope.nowUs = 500_011;
  assert.equal(evaluate(input).reason, "stale_observation");
  for (const [key, value] of [["foreground", false], ["displayId", "display-2"]]) {
    const input = fixture();
    input.observation[key] = value;
    assert.equal(evaluate(input).reason, "scope_changed");
  }
});

test("rejects missing, duplicated, disabled, invisible or incomplete controls", () => {
  for (const [key, value, reason] of [
    ["matchCount", 0, "missing_control"],
    ["matchCount", 2, "ambiguous_control"],
    ["matchCount", "1", "incomplete_observation"],
    ["enabled", false, "ineligible_control"],
    ["visible", false, "ineligible_control"],
    ["complete", false, "incomplete_observation"],
  ]) {
    const input = fixture();
    input.observation[key] = value;
    assert.equal(evaluate(input).reason, reason);
  }
});

test("rejects wrong names, roles, automation IDs and non-Ready baselines", () => {
  for (const [group, key, value] of [
    ["identity", "accessibleName", "Record test marker again"],
    ["identity", "role", "Link"],
    ["identity", "automationId", "other-control"],
    ["baseline", "status", "Waiting · marker-01 · 0"],
    ["baseline", "status", "Recorded · marker-01 · 1"],
    ["baseline", "count", 1],
  ]) {
    const input = fixture();
    input.observation[group][key] = value;
    assert.equal(evaluate(input).reason, "invalid_observation");
  }
});

test("rejects malformed envelopes, handles, coordinates and effect callbacks", () => {
  const tripwire = () => assert.fail("provider code ran during preflight");
  for (const observation of [
    null,
    { identity: fixture().observation.identity },
    { ...fixture().observation, x: 10 },
    { ...fixture().observation, dispatch: tripwire },
    new Proxy(fixture().observation, { ownKeys: tripwire, getPrototypeOf: tripwire }),
    Object.defineProperty(fixture().observation, "enabled", { get: tripwire }),
  ]) {
    assert.equal(evaluate({ ...fixture(), observation }).reason, "incomplete_observation");
  }
  const input = fixture();
  input.observation.identity.window.handle = Buffer.alloc(8);
  assert.equal(evaluate(input).reason, "invalid_observation");
  input.scope.nowUs = "12";
  assert.equal(evaluate(input).reason, "invalid_scope");
});

test("the result is deeply frozen and detached from provider data", () => {
  const input = fixture();
  const value = evaluate(input);
  assert.equal(value.ok, true);
  input.observation.identity.process.pid = 500;
  input.observation.baseline.marker = "marker-02";
  input.scope.identity.window.instanceId = "window-02";
  assert.equal(value.prepared.identity.process.pid, 100);
  assert.equal(value.prepared.baseline.marker, "marker-01");
  assert.equal(value.prepared.identity.window.instanceId, "window-01");
  function frozenData(item) {
    assert.notEqual(typeof item, "function");
    if (item && typeof item === "object") {
      assert.ok(Object.isFrozen(item));
      Object.values(item).forEach(frozenData);
    }
  }
  frozenData(value);
  frozenData(evaluate(input));
});

test("actual preflight runs with Guard, native, execution and approval effects denied", () => {
  const source = readFileSync(require.resolve("../app/controls/native-fixture-preflight"), "utf8");
  const blocked = [
    "Guard", "AXPress", "InvokePattern", "UIAInvoke", "pointer", "keyboard",
    "executor", "browserCdp", "approval", "journal", "Access",
  ];
  let effects = 0;
  const tripwire = () => {
    effects++;
    throw Error("effect tripwire");
  };
  const imports = new Map([
    ["node:util", require("node:util")],
    ["../agent/native-fixture-contract", contract],
  ]);
  const isolated = { exports: {} };
  compileFunction(source, ["require", "module", ...blocked])(
    (name) => imports.has(name) ? imports.get(name) : tripwire(),
    isolated,
    ...blocked.map(() => new Proxy(tripwire, { get: tripwire })),
  );
  const preflight = isolated.exports.preflightNativeFixture;
  assert.equal(evaluate(fixture(), preflight).ok, true);
  const wrong = fixture();
  wrong.observation.matchCount = 2;
  assert.equal(evaluate(wrong, preflight).reason, "ambiguous_control");
  assert.equal(effects, 0);
});

test("fixture read is ineligible on current native adapters and never falls back", async () => {
  const unexpected = () => assert.fail("no worker, helper or generic read should start");
  for (const adapter of [macAdapter(unexpected), createAdapter(unexpected), { snapshot: unexpected }]) {
    const access = new Access(adapter, 1000, { canDrainObservation: true });
    assert.equal(await access.observeFixture(), null);
    assert.equal(access.observing, false);
  }
  assert.equal(await new Access({ fixtureSnapshot: unexpected }).observeFixture(), null);
});

test("mock fixture reader holds the Access lease through cancellation and drainage", async () => {
  for (const platform of ["darwin", "win32"]) {
    const input = fixture(platform);
    const pending = Promise.withResolvers();
    const tripwire = () => assert.fail("competing input or generic read was dispatched");
    let signal;
    let reads = 0;
    const access = new Access({
      fixtureSnapshot(options) {
        reads++;
        signal = options.signal;
        assert.equal(options.awaitDrain, true);
        return reads === 1 ? pending.promise : input.observation;
      },
      snapshot: tripwire,
      matches: tripwire,
      press: tripwire,
    }, 1000, { canDrainObservation: true });
    const cancel = new AbortController();
    const read = access.observeFixture(cancel.signal);
    cancel.abort();
    assert.equal(signal.aborted, true);
    assert.equal(access.observing, true);
    assert.equal(await access.observeFixture(), null);
    assert.equal(await access.run("snapshot"), null);
    assert.equal(await access.run("press"), null);
    pending.resolve(input.observation);
    assert.equal(await read, null);
    assert.equal(access.observing, false);
    assert.equal(evaluate({ ...input, observation: await access.observeFixture() }).ok, true);
    assert.equal(reads, 2);
  }
});

test("fixture outcome needs a distinct, fresh Recorded readback in the enrolled generation", () => {
  const { OutcomeMonitor, Outcome } = require("../app/agent/outcome-monitor");
  const { request, observation, scope } = fixture("win32");
  const before = preflightNativeFixture(request, observation, scope);
  assert.equal(before.ok, true);
  const monitor = new OutcomeMonitor();
  const settledUs = 12;
  assert.equal(
    monitor.classifyNativeFixture(before, { delivered: true }, settledUs),
    Outcome.UNCERTAIN,
  );
  const readback = {
    scope: { ...scope, nowUs: 14 },
    observation: {
      ...observation,
      enabled: false,
      baseline: {
        ...observation.baseline,
        observationId: "observation-3",
        captureSequence: 3,
        captureStartUs: 13,
        captureEndUs: 14,
        status: "Recorded · marker-01 · 1",
        count: 1,
      },
    },
  };
  assert.equal(
    monitor.classifyNativeFixture(before, readback, settledUs),
    Outcome.SUCCESS,
  );
  for (const change of [
    { observationId: "observation-2" },
    { captureSequence: 2 },
    { captureStartUs: 11 },
    { count: 2 },
    { adapterGeneration: 4 },
    { sessionId: "session-2" },
    { marker: "marker-02" },
  ]) {
    const input = structuredClone(readback);
    Object.assign(input.observation.baseline, change);
    assert.equal(
      monitor.classifyNativeFixture(before, input, settledUs),
      Outcome.UNCERTAIN,
    );
  }
});
