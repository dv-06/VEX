const assert = require("node:assert/strict");
const { test } = require("node:test");
const { BUILDS, TARGET } = require("../app/agent/native-fixture-contract");
const {
  createDiagnosticSession,
} = require("./fixtures/native-m3/diagnostic-session");

function rehearsal(platform = "win32", adapters = {}) {
  const identity = {
    platform,
    ...BUILDS[platform],
    ...TARGET,
    sessionId: "session-1",
    process: { pid: 30, instanceId: "process-1" },
    window: { instanceId: "window-01" },
  };
  const displayId = "display-1";
  let clock = 100;
  const state = {
    identity,
    displayId,
    foreground: true,
    visible: true,
    unoccluded: true,
    sessionId: identity.sessionId,
    marker: "marker-01",
    count: 0,
    status: "Ready · marker-01 · 0",
  };

  function freshSample(ticket) {
    const { marker, count, status, sessionId } = state;
    return {
      identity: structuredClone(identity),
      displayId,
      complete: true,
      matchCount: 1,
      foreground: true,
      enabled: true,
      visible: true,
      baseline: {
        marker,
        count,
        status,
        sessionId,
        observationId: ticket.observationId,
        adapterGeneration: ticket.generation,
        captureSequence: ticket.captureSequence,
        captureStartUs: ++clock,
        captureEndUs: ++clock,
      },
    };
  }

  let readNumber = 0;
  return createDiagnosticSession({
    identity,
    displayId,
    generation: adapters.generation ?? 1,
    nowUs: () => ++clock,
    readVisible: async () => {
      const sample = { ...structuredClone(state), capturedUs: ++clock };
      return adapters.visible ? adapters.visible(sample, ++readNumber) : sample;
    },
    readProbe: async (ticket, signal) => {
      const sample = freshSample(ticket);
      return adapters.probe ? adapters.probe(sample, ticket, signal) : sample;
    },
  });
}

const signal = () => new AbortController().signal;

test("independent before/after state corroborates fresh evidence on both platform contracts", async () => {
  for (const platform of ["win32", "darwin"]) {
    const session = rehearsal(platform);
    const first = await session.observe(signal());
    const second = await session.observe(signal());
    assert.equal(first.ok, true);
    assert.equal(first.qualified, false);
    assert.equal(first.ticket.launch, second.ticket.launch);
    assert.equal(second.ticket.captureSequence, 2);
    assert.notEqual(first.ticket.observationId, second.ticket.observationId);
  }
});

test("refuses missing visual corroboration, occlusion, changed display, and contradictory Ready state", async () => {
  for (const [edit, reason] of [
    [{ unoccluded: undefined }, "independent_scope"],
    [{ visible: false }, "independent_scope"],
    [{ foreground: false }, "independent_scope"],
    [{ displayId: "display-2" }, "independent_scope"],
    [{ sessionId: "session-2" }, "independent_scope"],
    [{ marker: "marker-02" }, "independent_baseline"],
    [{ status: "Recorded · marker-01 · 1", count: 1 }, "independent_baseline"],
  ]) {
    const session = rehearsal("win32", {
      visible: (sample, n) => (n === 2 ? { ...sample, ...edit } : sample),
    });
    assert.equal((await session.observe(signal())).reason, reason);
  }
});

test("refuses stale, future, out-of-order, restarted, replaced and cross-session probe samples", async () => {
  for (const [edit, reason] of [
    [
      (s) => {
        s.baseline.captureStartUs = 0;
      },
      "stale_observation",
    ],
    [
      (s) => {
        s.baseline.captureEndUs += 20;
      },
      "stale_observation",
    ],
    [
      (s) => {
        s.baseline.captureEndUs = 0;
      },
      "invalid_observation",
    ],
    [
      (s) => {
        s.baseline.adapterGeneration++;
      },
      "stale_observation",
    ],
    [
      (s) => {
        s.baseline.captureSequence++;
      },
      "observation_ticket",
    ],
    [
      (s) => {
        s.identity.process.instanceId = "process-2";
      },
      "identity_changed",
    ],
    [
      (s) => {
        s.identity.window.instanceId = "window-02";
      },
      "identity_changed",
    ],
    [
      (s) => {
        s.identity.sessionId = s.baseline.sessionId = "session-2";
      },
      "identity_changed",
    ],
  ]) {
    const session = rehearsal("win32", {
      probe: (sample) => {
        edit(sample);
        return sample;
      },
    });
    assert.equal((await session.observe(signal())).reason, reason);
  }
});

test("the old frame cannot be reused within or across launches even with the same Ready marker", async () => {
  let first;
  const session = rehearsal("win32", { probe: (sample) => (first ??= sample) });
  assert.equal((await session.observe(signal())).ok, true);
  assert.equal((await session.observe(signal())).reason, "stale_observation");
  const replay = rehearsal("win32", { probe: () => first });
  assert.equal((await replay.observe(signal())).reason, "observation_ticket");

  const restarted = rehearsal("win32", {
    generation: 2,
    probe: () => first,
  });
  assert.equal((await restarted.observe(signal())).reason, "stale_observation");
});

test("cancellation and retirement refuse delayed reader output and keep admission blocked until settlement", async () => {
  for (const invalidate of ["cancel", "retire"]) {
    let started, release;
    const waiting = new Promise((resolve) => {
      started = resolve;
    });
    const draining = new Promise((resolve) => {
      release = resolve;
    });
    const session = rehearsal("win32", {
      probe: async (sample) => {
        started();
        await draining;
        return sample;
      },
    });
    const controller = new AbortController();
    assert.equal(
      (await session.observe(AbortSignal.abort())).reason,
      "cancelled",
    );
    const pending = session.observe(controller.signal);
    await waiting;
    if (invalidate === "cancel") controller.abort();
    else session.retire();
    assert.equal((await session.observe(signal())).reason, "reader_pending");
    release();
    assert.equal((await pending).reason, "observation_invalidated");
    if (invalidate === "retire")
      assert.equal((await session.observe(signal())).reason, "launch_retired");
  }
});

test("a missing or future independent timestamp never starts the probe", async () => {
  for (const capturedUs of [undefined, 1000000, 0]) {
    const session = rehearsal("win32", {
      visible: (sample) => ({ ...sample, capturedUs }),
      probe: () => assert.fail("invalid independent evidence started a probe"),
    });
    assert.equal(
      (await session.observe(signal())).reason,
      "independent_freshness",
    );
  }
});
