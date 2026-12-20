const { test } = require("node:test");
const { spawnSync } = require("node:child_process");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { AgentController } = require("../app/agent/agent");
const { VexStore } = require("../app/ai/store");
const contract = require("../app/agent/native-fixture-contract");

const request = {
  version: contract.VERSION,
  action: contract.ACTION,
  fixtureId: contract.FIXTURE_ID.TEST_MARKER,
  requestId: "request-1",
};

function setup(t, options = {}) {
  const directory = options.db ? null : mkdtempSync(join(tmpdir(), "vex-fixture-lifecycle-"));
  const db = options.db ?? join(directory, "fixture.sqlite");
  const store = new VexStore(db);
  t.after(() => {
    if (!store.closed) store.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });
  const identity = {
    platform: "darwin",
    ...contract.BUILDS.darwin,
    ...contract.TARGET,
    process: { pid: 100, instanceId: "process-1" },
    window: { instanceId: "window-01" },
    sessionId: "session-1",
  };
  let now = 0;
  let sequence = 0;
  let sends = 0;
  let clockOffset = 0;
  function evidence(recorded = false) {
    const n = ++sequence;
    const captureStartUs = ++now;
    const captureEndUs = ++now;
    return {
      observation: {
        identity: structuredClone(identity),
        baseline: {
          observationId: `observation-${n}`,
          adapterGeneration: 1,
          captureSequence: n,
          captureStartUs,
          captureEndUs,
          sessionId: identity.sessionId,
          status: recorded ? "Recorded · marker-01 · 1" : "Ready · marker-01 · 0",
          marker: "marker-01",
          count: recorded ? 1 : 0,
        },
        displayId: "display-1",
        complete: true,
        foreground: true,
        matchCount: 1,
        enabled: !recorded,
        visible: true,
      },
      scope: {
        identity: structuredClone(identity),
        displayId: "display-1",
        adapterGeneration: 1,
        afterSequence: n - 1,
        notBeforeUs: 0,
        nowUs: now,
      },
    };
  }
  const executor = new Proxy({}, {
    get() { assert.fail("generic executor must not run"); },
  });
  const adapter = {
    nowUs: () => now + clockOffset,
    checkScope: () => true,
    observe: () => evidence(),
    activateOnce: async () => {
      sends++;
      const persisted = new VexStore(db);
      try {
        const [intent] = persisted.getSetting("agent.actionAttempts.v1");
        assert.equal(intent.phase, "dispatch_intent");
        assert.equal(intent.approvalState, "approved");
        assert.equal(intent.nativeFixture.requestId, request.requestId);
      } finally {
        persisted.close();
      }
      await options.delivery?.();
    },
    readback: () => {
      const next = evidence(true);
      options.mutateReadback?.(next);
      return next;
    },
  };
  const controller = new AgentController({ executor, store, nativeFixture: adapter });
  const approval = (owner = controller) => new Promise((resolve) => {
    function observe(snapshot) {
      const token = snapshot.current?.approvalPending?.token;
      if (!token) return;
      owner.off("update", observe);
      resolve(token);
    }
    owner.on("update", observe);
  });
  return {
    controller, store, executor, db, adapter, identity, approval,
    sends: () => sends,
    expire: () => { clockOffset = 11_000_000; },
  };
}

test("controller requires one user approval, persists intent before delivery and verifies independent readback", async (t) => {
  const f = setup(t);
  const token = f.approval();
  const task = f.controller.runNativeFixture(request);
  await assert.rejects(f.controller.runNativeFixture(request), /currently running/);
  assert.equal(f.sends(), 0);
  const grant = await token;
  assert.equal(f.controller.resolveApproval(true, grant), true);
  assert.equal(f.controller.resolveApproval(true, grant), false);
  assert.equal((await task).status, "COMPLETED");
  assert.equal(f.sends(), 1);
  assert.equal(f.controller.journal.read()[0].phase, "settled");
  await assert.rejects(f.controller.runNativeFixture(request), /duplicate fixture/);
  assert.equal(f.sends(), 1);
});

test("denial, expiry, pause, identity change and failed journal writes send nothing", async (t) => {
  for (const fault of ["denied", "expired", "paused", "identity", "storage"]) {
    const f = setup(t);
    const waiting = f.approval();
    const task = f.controller.runNativeFixture(request);
    const token = await waiting;
    if (fault === "expired") f.expire();
    if (fault === "paused") f.controller.pause();
    if (fault === "identity") f.identity.window.instanceId = "window-02";
    if (fault === "storage") f.store.setSetting = () => { throw Error("injected write failure"); };
    f.controller.resolveApproval(fault !== "denied", token);
    await assert.rejects(task, /Blocked|injected write failure/);
    assert.equal(f.sends(), 0, fault);
  }
});

test("wrong-window and stale readback leave the attempted effect unresolved", async (t) => {
  for (const fault of ["window", "old", "wrong-status"]) {
    const f = setup(t, { mutateReadback({ observation }) {
      if (fault === "window") observation.identity.window.instanceId = "window-02";
      if (fault === "old") observation.baseline.captureSequence = 2;
      if (fault === "wrong-status") observation.baseline.status = "Recorded · marker-02 · 1";
    } });
    const token = f.approval();
    const task = f.controller.runNativeFixture(request);
    f.controller.resolveApproval(true, await token);
    assert.equal((await task).status, "PARTIALLY_COMPLETED");
    assert.equal(f.sends(), 1);
    assert.equal(f.controller.journal.unresolved()[0].phase, "uncertain");
  }
});

test("Stop leaves an unresolved effect, holds admission until settlement and recovery never replays", async (t) => {
  const entered = Promise.withResolvers();
  const settled = Promise.withResolvers();
  const f = setup(t, { delivery() {
    entered.resolve();
    return settled.promise;
  } });
  const token = f.approval();
  const task = f.controller.runNativeFixture(request);
  f.controller.resolveApproval(true, await token);
  await entered.promise;
  f.controller.stop();
  assert.equal((await task).status, "STOPPED");
  assert.equal(f.controller.journal.unresolved()[0].phase, "uncertain");
  await assert.rejects(f.controller.runTask("competing"), /drainage/);
  settled.resolve();
  await new Promise((resolve) => setImmediate(resolve));

  const reopened = new VexStore(f.db);
  try {
    const restarted = new AgentController({
      store: reopened, executor: f.executor, nativeFixture: f.adapter,
    });
    await assert.rejects(restarted.runNativeFixture(request), /unresolved/);
    const review = f.approval(restarted);
    const recovery = restarted.runTask("review interrupted task");
    restarted.resolveApproval(true, await review);
    await assert.rejects(recovery, /No action was replayed/);
    assert.equal(restarted.journal.read()[0].phase, "reviewed");
    assert.equal(f.sends(), 1);
  } finally {
    reopened.close();
  }
});

test("ordinary controllers expose no usable native fixture route", async () => {
  await assert.rejects(new AgentController({}).runNativeFixture(request), /fixture unavailable/);
});

const crashPoint = process.env.VEX_FIXTURE_CRASH_POINT;

if (crashPoint) {
  test("fixture crash child", async (t) => {
    const fixture = setup(t, {
      db: process.env.VEX_FIXTURE_CRASH_DB,
      delivery() {
        if (crashPoint === "during_delivery") process.exit(74);
      },
      mutateReadback() {
        if (crashPoint === "before_readback") process.exit(74);
      },
    });
    const save = fixture.controller.journal.saveFixture.bind(fixture.controller.journal);
    fixture.controller.journal.saveFixture = (record, options) => {
      if (options?.admission && crashPoint === "before_intent") process.exit(74);
      save(record, options);
      if (options?.admission && crashPoint === "after_intent") process.exit(74);
      if (record.phase === "settled" && crashPoint === "after_finalization") process.exit(74);
    };
    const waiting = fixture.approval();
    const running = fixture.controller.runNativeFixture(request);
    fixture.controller.resolveApproval(true, await waiting);
    await running;
    assert.fail("crash boundary not reached");
  });
} else {
  test("process exit preserves fixture intent across each dispatch boundary", (t) => {
    for (const [point, expected] of [
      ["before_intent", undefined],
      ["after_intent", "dispatch_intent"],
      ["during_delivery", "dispatch_intent"],
      ["before_readback", "dispatch_intent"],
      ["after_finalization", "settled"],
    ]) {
      const directory = mkdtempSync(join(tmpdir(), "vex-fixture-crash-"));
      t.after(() => rmSync(directory, { recursive: true, force: true }));
      const db = join(directory, "crash.sqlite");
      const result = spawnSync(process.execPath, [
        "--test-name-pattern=^fixture crash child$",
        __filename,
      ], {
        env: { ...process.env, VEX_FIXTURE_CRASH_DB: db, VEX_FIXTURE_CRASH_POINT: point },
        encoding: "utf8",
        timeout: 5000,
      });
      assert.equal(result.status, 74, result.stderr || result.stdout);
      const store = new VexStore(db);
      try {
        const controller = new AgentController({ store });
        assert.equal(controller.journal.read()[0]?.phase, expected);
        assert.equal(controller.journal.unresolved().length, expected === "dispatch_intent" ? 1 : 0);
      } finally {
        store.close();
      }
    }
  });
}

test("scope loss after commit closes before send and a lost final write preserves intent", async (t) => {
  for (const fault of ["lost_scope", "lost_final_write"]) {
    const f = setup(t);
    let scope = true;
    f.adapter.checkScope = () => scope;
    const save = f.controller.journal.saveFixture.bind(f.controller.journal);
    f.controller.journal.saveFixture = (record, options) => {
      if (fault === "lost_final_write" && record.phase === "settled")
        throw Error("injected final write failure");
      save(record, options);
      if (options?.admission && fault === "lost_scope") scope = false;
    };
    const waiting = f.approval();
    const run = f.controller.runNativeFixture(request);
    f.controller.resolveApproval(true, await waiting);
    await assert.rejects(run, /scope changed|injected final write failure/);
    const [record] = f.controller.journal.read();
    if (fault === "lost_scope") {
      assert.equal(f.sends(), 0);
      assert.equal(record.phase, "closed");
      assert.equal(record.dispatchState, "not_dispatched");
    } else {
      assert.equal(f.sends(), 1);
      assert.equal(record.phase, "dispatch_intent");
      await assert.rejects(f.controller.runTask("competing"), /storage needs review/);
    }
  }
});
