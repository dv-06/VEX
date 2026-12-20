"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { compileFunction } = require("node:vm");
const contract = require("../app/agent/native-fixture-contract");

function fixture(platform = "darwin") {
  return {
    request: {
      version: 1,
      action: "record_test_marker",
      fixtureId: "vex-native-test-marker",
      requestId: "request-1",
      correlationId: "diagnostic-1",
    },
    identity: {
      platform,
      ...contract.BUILDS[platform],
      process: { pid: 100, instanceId: "process-1" },
      window: { instanceId: "window-01" },
      sessionId: "session-1",
      automationId: "vex.native-fixture.record-test-marker",
      accessibleName: "Record test marker",
      role: "Button",
    },
    observation: {
      observationId: "observation-1",
      adapterGeneration: 1,
      captureSequence: 2,
      captureStartUs: 10,
      captureEndUs: 11,
      sessionId: "session-1",
      status: "Ready · marker-01 · 0",
      marker: "marker-01",
      count: 0,
    },
  };
}

function rejects(edit, reason) {
  const input = fixture();
  edit(input);
  assert.throws(() => contract.prepareFixtureAction(input), {
    name: "TypeError",
    message: `Invalid native fixture contract: ${reason}`,
  });
}

test("accepts the fixed versioned request and the single transition on both platforms", () => {
  for (const platform of ["darwin", "win32"]) {
    const input = fixture(platform);
    delete input.request.correlationId;
    assert.deepEqual(contract.validateFixtureRequest(input.request), input.request);
    const value = contract.prepareFixtureAction(input);
    assert.equal(value.identity.platform, platform);
    assert.equal(value.action, "record_test_marker");
    assert.deepEqual(value.baseline, input.observation);
    assert.deepEqual(value.args, { marker: "marker-01" });
    assert.deepEqual(value.expected, {
      status: "Recorded · marker-01 · 1",
      marker: "marker-01",
      count: 1,
    });
  }
});

test("rejects unsupported action, fixture, version, platform and build", () => {
  for (const [key, value] of [
    ["action", "click"], ["fixtureId", "other-fixture"], ["version", 2], ["version", "1"],
  ]) {
    rejects(({ request }) => { request[key] = value; }, key);
  }
  rejects(({ identity }) => { identity.platform = "linux"; }, "platform");
  rejects(({ identity }) => { identity.buildId = contract.BUILDS.win32.buildId; }, "buildId");
  rejects(({ identity }) => { identity.executableId = "Calculator"; }, "executableId");
});

test("requires every target identity field and rejects malformed instance identities", () => {
  for (const key of Object.keys(fixture().identity)) {
    rejects(({ identity }) => { delete identity[key]; }, key);
  }
  rejects(({ identity }) => { delete identity.process.instanceId; }, "instanceId");
  rejects(({ identity }) => { delete identity.window.instanceId; }, "instanceId");
  rejects(({ identity }) => { identity.process.pid = "100"; }, "process.pid");
  rejects(({ identity }) => { identity.process.pid = 0x100000000; }, "process.pid");
  rejects(({ identity }) => { identity.process.instanceId = ""; }, "process.instanceId");
  rejects(({ identity }) => { identity.window.instanceId = "0x123456"; }, "window.instanceId");
  rejects(({ identity }) => { identity.sessionId = "session-1\n"; }, "sessionId");
  rejects(({ observation }) => { observation.sessionId = "session-2"; }, "observation session");
});

test("requires exact accessible name, semantic role and automation ID", () => {
  for (const [key, value] of [
    ["accessibleName", "record test marker"], ["role", "AXButton"],
    ["automationId", "vex.native-fixture.another-button"],
  ]) {
    rejects(({ identity }) => { identity[key] = value; }, key);
  }
});

test("requires exact ready baseline, count, marker and valid capture ordering", () => {
  for (const key of Object.keys(fixture().observation)) {
    rejects(({ observation }) => { delete observation[key]; }, key);
  }
  for (const [key, value, reason] of [
    ["status", "Recorded · marker-01 · 1", "baseline status"],
    ["status", "Ready · marker-02 · 0", "baseline status"],
    ["status", "Ready · marker-01 · 0 ", "baseline status"],
    ["marker", "marker\n1", "marker"],
    ["marker", "m".repeat(33), "marker"],
    ["count", 1, "baseline count"],
    ["count", "0", "baseline count"],
    ["count", -0, "baseline count"],
    ["adapterGeneration", 0, "adapterGeneration"],
    ["captureSequence", 1.5, "captureSequence"],
    ["captureStartUs", Infinity, "captureStartUs"],
    ["captureEndUs", 9, "captureEndUs"],
  ]) {
    rejects(({ observation }) => { observation[key] = value; }, reason);
  }
});

test("rejects duplicate IDs within a contract and across composed records", () => {
  for (const edit of [
    ({ request }) => { request.correlationId = request.requestId; },
    ({ identity }) => { identity.window.instanceId = identity.process.instanceId; },
    ({ observation }) => { observation.observationId = observation.sessionId; },
    ({ request, observation }) => { request.requestId = observation.observationId; },
  ]) {
    rejects(edit, "duplicate identifiers");
  }
});

test("rejects oversized values and unrecognized fields at every boundary", () => {
  rejects(({ request }) => { request.requestId = "a".repeat(65); }, "requestId");
  rejects(({ request }) => { request.correlationId = "a".repeat(33); }, "correlationId");
  rejects(({ request }) => { request.correlationId = undefined; }, "correlationId");
  for (const edit of [
    (input) => { input.approvalToken = "approval-1"; },
    ({ request }) => { request.shell = "anything"; },
    ({ identity }) => { identity.window.title = "arbitrary"; },
    ({ identity }) => { identity.process.handle = 123; },
    ({ identity }) => { identity.window.handle = Buffer.alloc(8); },
    ({ observation }) => { observation.x = 0; },
    ({ observation }) => { observation[Symbol("handle")] = 123; },
  ]) {
    rejects(edit, "unknown field");
  }
});

test("rejects accessors, proxies, foreign prototypes and executable data", () => {
  const trip = () => assert.fail("validation executed caller code");
  rejects(({ request }) => {
    Object.defineProperty(request, "requestId", { enumerable: true, get: trip });
  }, "expected enumerable data fields");
  rejects((input) => {
    input.identity = new Proxy(input.identity, { getPrototypeOf: trip, ownKeys: trip });
  }, "expected a plain record");
  rejects((input) => {
    input.identity.window = Object.create({ instanceId: "window-01" });
  }, "expected a plain record");
  rejects(({ request }) => { request.requestId = trip; }, "requestId");
  rejects((input) => { input.activateOnce = trip; }, "unknown field");
});

test("makes a deterministic, recursively frozen data copy", () => {
  const input = fixture();
  const value = contract.prepareFixtureAction(input);
  const reordered = Object.assign(Object.create(null), {
    observation: input.observation,
    identity: input.identity,
    request: input.request,
  });
  assert.deepEqual(contract.prepareFixtureAction(reordered), value);
  assert.equal(JSON.stringify(contract.prepareFixtureAction(reordered)), JSON.stringify(value));

  input.request.requestId = "request-9";
  input.identity.process.pid = 999;
  input.identity.window.instanceId = "window-99";
  input.observation.marker = "marker-99";
  assert.equal(value.request.requestId, "request-1");
  assert.equal(value.identity.process.pid, 100);
  assert.equal(value.identity.window.instanceId, "window-01");
  assert.equal(value.baseline.marker, "marker-01");
  assert.equal(value.args.marker, "marker-01");
  assert.throws(() => { value.identity.window.instanceId = "window-99"; }, TypeError);

  function frozenData(item) {
    if (item === null || typeof item !== "object") {
      assert.notEqual(typeof item, "function");
      return;
    }
    assert.ok(Object.isFrozen(item));
    Object.values(item).forEach(frozenData);
  }
  frozenData(value);
  frozenData(contract.BUILDS);
  frozenData(contract.TARGET);
});

test("real contract executes with all delivery and observation dependencies denied", () => {
  const source = readFileSync(require.resolve("../app/agent/native-fixture-contract"), "utf8");
  const surfaces = [
    "Guard", "Access", "AXPress", "UIA", "executor", "browserCdp",
    "pointer", "keyboard", "driver",
  ];
  const blocked = (name) => new Proxy(() => {}, {
    get() { assert.fail(`unexpected capability access: ${name}`); },
    apply() { assert.fail(`unexpected capability invocation: ${name}`); },
    construct() { assert.fail(`unexpected capability construction: ${name}`); },
  });
  const imports = [];
  const guardedRequire = (name) => {
    imports.push(name);
    assert.equal(name, "node:util");
    return require(name);
  };
  const isolated = { exports: {} };
  compileFunction(source, ["require", "module", ...surfaces])(
    guardedRequire, isolated, ...surfaces.map(blocked),
  );
  const input = fixture();
  const actual = isolated.exports;
  assert.deepEqual(actual.validateFixtureRequest(input.request), input.request);
  assert.deepEqual(actual.validateFixtureIdentity(input.identity), input.identity);
  assert.deepEqual(actual.validateBaselineObservation(input.observation), input.observation);
  assert.deepEqual(actual.prepareFixtureAction(input), contract.prepareFixtureAction(input));
  assert.throws(() => actual.prepareFixtureAction({ ...input, dispatch: blocked("dispatch") }),
    /unknown field/);
  assert.deepEqual(imports, ["node:util"]);
});
