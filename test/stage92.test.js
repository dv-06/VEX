const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { performance } = require("node:perf_hooks");
const { AgentController } = require("../app/agent/agent");
const { Access, macAdapter } = require("../app/controls/platform");
const { createAdapter } = require("../app/controls/windows");
const {
  compileWorkflowPlan,
  publishWorkflowStatus,
  withWorkflowCursor,
  workflow,
} = require("../app/workflows");

test("Stage 9.2 compiler preserves literal binding and stable definition identity", () => {
  const lines = ["wait", "wait for {{item}}", "expect Alpha", "type {{query}}"];
  const plan = compileWorkflowPlan(
    "example-name",
    lines,
    JSON.stringify({ item: "Alpha", query: "Case  Sensitive" }),
  );
  assert.deepEqual(
    plan,
    compileWorkflowPlan(
      "example-name",
      lines,
      '{"item":"Alpha","query":"Case  Sensitive"}',
    ),
  );
  assert.equal(plan.steps[3].args.text, "Case  Sensitive");
  assert.equal(plan.version, 1);
  assert.equal(plan.sourceVersion, 0);
  const rebound = compileWorkflowPlan(
    "example-name",
    lines,
    '{"item":"Beta","query":"other"}',
  );
  assert.equal(rebound.definitionDigest, plan.definitionDigest);
  assert.deepEqual(
    rebound.steps.map((s) => s.id),
    plan.steps.map((s) => s.id),
  );
  assert.throws(
    () => compileWorkflowPlan("example-name", Array(9).fill("wait")),
    /steps/,
  );
  assert.throws(
    () => compileWorkflowPlan("example-name", ["wait", "run shell code"]),
    /Unknown/,
  );
  assert.throws(
    () =>
      compileWorkflowPlan(
        "example-name",
        ["expect {{label}}"],
        '{"label":"A","extra":"B"}',
      ),
    /Expected inputs/,
  );
});

test("Stage 9.2 legacy load does not change stored v0 bytes", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vex92m-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "workflows.json");
  const contents = '{ "example-name": ["wait", "type {{query}}"] }\n';
  fs.writeFileSync(file, contents);
  let received;
  await workflow("run workflow Example Name with Case Sensitive", {
    directory,
    guard: { signal: new AbortController().signal },
    run: async (steps) => {
      received = steps;
    },
  });
  assert.deepEqual(received, [
    { action: "wait" },
    { action: "type", text: "Case Sensitive" },
  ]);
  assert.equal(fs.readFileSync(file, "utf8"), contents);
});

function runController(lines, options = {}) {
  const controller =
    options.controller ??
    new AgentController({
      executor: new Proxy(
        {},
        {
          get() {
            assert.fail("No executor for a read-only workflow");
          },
        },
      ),
      planner: {
        createPlan() {
          assert.fail("No planner");
        },
      },
      decisionCoordinator: {
        start() {
          assert.fail("No models");
        },
      },
    });
  const plan = compileWorkflowPlan("fixture", lines);
  const promise = controller.runTask("run workflow fixture", {
    readOnlyWorkflow: {
      plan,
      read: async () => [],
      matches: async () => true,
      check: async () => {},
      ...options,
    },
  });
  return { controller, promise };
}

test("Stage 9.2 controller owns elapsed waits and immediate exact expectations", async () => {
  const start = performance.now();
  let reads = 0;
  const { controller, promise } = runController(["wait", "expect Alpha"], {
    read: async () => {
      reads++;
      return [{ name: "Alpha", role: "button", target: { window: "fixture" } }];
    },
  });
  await assert.rejects(
    runController(["wait"], { controller }).promise,
    /already running|currently running/,
  );
  assert.equal((await promise).status, "COMPLETED");
  assert.equal(reads, 1);
  assert.ok(performance.now() - start >= 390);
  assert.deepEqual(controller.journal.read(), []);
});

test("Stage 9.2 missing, stale, duplicate or wrong-window evidence stays partial", async () => {
  const item = { name: "Alpha", role: "button", target: { window: "one" } };
  for (const options of [
    { read: async () => [] },
    { read: async () => [item, item] },
    { read: async () => [item], matches: async () => false },
  ]) {
    assert.equal(
      (await runController(["expect Alpha"], options).promise).status,
      "PARTIALLY_COMPLETED",
    );
  }
  let calls = 0;
  const result = await runController(["wait for Alpha", "expect Alpha"], {
    read: async () =>
      ++calls === 1 ? [item] : [{ ...item, target: { window: "two" } }],
  }).promise;
  assert.equal(result.status, "PARTIALLY_COMPLETED");
});

test("Stage 9.2 slow observation reaches deadline and late read cannot verify", async () => {
  const observation = Promise.withResolvers();
  let matches = 0;
  let nativeSignal;
  const access = new Access(
    {
      snapshot({ signal }) {
        nativeSignal = signal;
        return observation.promise;
      },
    },
    1000,
    { canDrainObservation: true },
  );
  const { controller, promise } = runController(["wait for Alpha"], {
    read: (signal) => access.observe("snapshot", {}, signal),
    matches: async () => {
      matches++;
      return true;
    },
  });
  // Keep the event loop alive for the unref'ed production deadline.
  const keepAlive = setTimeout(() => {}, 4500);
  try {
    assert.equal((await promise).status, "PARTIALLY_COMPLETED");
    assert.equal(controller.isRunning(), false);
    assert.equal(nativeSignal.aborted, true);
    assert.equal(access.observing, true);
    assert.equal(await access.run("snapshot"), null);
  } finally {
    clearTimeout(keepAlive);
    observation.resolve([{ name: "Alpha", target: { window: "one" } }]);
  }
  await tick();
  assert.equal(access.observing, false);
  assert.equal(matches, 0);
});

test("Stage 9.2 stop and takeover prevent later observation and completion", async () => {
  let started;
  const observing = new Promise((resolve) => {
    started = resolve;
  });
  const { controller, promise } = runController(["expect Alpha", "wait"], {
    read: () => {
      started();
      return new Promise(() => {});
    },
  });
  await observing;
  controller.stop();
  assert.equal((await promise).status, "STOPPED");
  const takeover = runController(["expect Alpha"], {
    check: async () => {
      throw Error("Blocked: takeover");
    },
  });
  await assert.rejects(takeover.promise, /takeover/);
});

test("Stage 9.2 rejects whole unsupported Quick Bar plan with no fallback", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vex92m-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(directory, "workflows.json"),
    '{"example":["wait","click Alpha"]}',
  );
  await assert.rejects(
    workflow("run workflow example", {
      directory,
      readOnlyRun: () => assert.fail("read-only owner"),
      run: () => assert.fail("legacy fallback"),
    }),
    /support only/,
  );
});

const tick = () => new Promise((resolve) => setImmediate(resolve));
const alpha = { name: "Alpha", role: "button", target: { window: "fixture" } };

test("F1 initialization failure preserves error identity and releases ownership", async () => {
  const { controller, promise } = runController(["expect Alpha"]);
  await promise;
  const original = Error("initialization fixture");
  let competing;
  controller.once("update", () => {
    assert.equal(controller.isRunning(), true);
    competing = assert.rejects(
      runController(["expect Alpha"], { controller }).promise,
      /currently running/,
    );
    controller.stop();
    throw original;
  });
  await assert.rejects(
    runController(["expect Alpha"], { controller }).promise,
    (error) => error === original,
  );
  await competing;
  assert.equal(controller.isRunning(), false);
  controller.stop();
  const next = runController(["expect Alpha"], {
    controller,
    read: async () => [alpha],
  });
  assert.equal((await next.promise).status, "COMPLETED");
  assert.equal(controller.isRunning(), false);
});

test("F2 invalidation during cursor read or at final controller admission starts no task", async () => {
  const { controller, promise } = runController(["expect Alpha"]);
  await promise;
  let updates = 0;
  controller.on("update", () => updates++);
  for (const phase of ["cursor", "admission", "current"]) {
    let current = true;
    const stop = () => {
      controller.stop();
      current = false;
    };
    const checkAdmission = () => {
      if (!current) throw Error("Blocked: stale token");
    };
    let reads = 0;
    const run = withWorkflowCursor(
      async () => {
        if (phase === "cursor") await Promise.resolve().then(stop);
        return { x: 0, y: 0 };
      },
      checkAdmission,
      () => {
        if (phase === "admission") stop();
        return runController(["expect Alpha"], {
          controller,
          checkAdmission,
          read: async () => {
            reads++;
            return [alpha];
          },
        }).promise;
      },
    );
    if (phase === "current") {
      assert.equal((await run).status, "COMPLETED");
      assert.equal(reads, 1);
    } else {
      await assert.rejects(run, /stale token/);
      assert.equal(reads, 0);
      assert.equal(updates, 0);
    }
  }
});

test("F2 Stop after acquisition and an epoch change during observation prevent progress", async () => {
  const { controller, promise } = runController(["expect Alpha"]);
  await promise;
  controller.once("update", () => controller.stop());
  const stopped = runController(["expect Alpha"], {
    controller,
    read: () => assert.fail("stopped during initialization"),
  });
  assert.equal((await stopped.promise).status, "STOPPED");

  let current = true;
  let reads = 0;
  const checkAdmission = () => {
    if (!current) throw Error("Blocked: stale token");
  };
  const stale = runController(["expect Alpha", "expect Beta"], {
    controller,
    checkAdmission,
    check: async () => checkAdmission(),
    read: async () => {
      reads++;
      await Promise.resolve();
      current = false;
      return [alpha];
    },
    matches: () => assert.fail("stale observation cannot match"),
  });
  await assert.rejects(stale.promise, /stale token/);
  assert.equal(reads, 1);
});

test("F2 late success and failure cannot replace a newer status", async () => {
  for (const error of [false, true]) {
    let revision = 0;
    const messages = [];
    const publish = (message) => {
      revision++;
      messages.push(message);
    };
    const { promise, resolve, reject } = Promise.withResolvers();
    const settled = publishWorkflowStatus(
      () => promise,
      () => revision === 0,
      publish,
    );
    publish("Newer status");
    if (error) reject(Error("Old error"));
    else resolve("Old success");
    await settled;
    assert.deepEqual(messages, ["Newer status"]);
  }
  const messages = [];
  await publishWorkflowStatus(
    async () => "Current success",
    () => true,
    (message) => messages.push(message),
  );
  assert.deepEqual(messages, ["Current success"]);
});

test("F3 Stop settles the workflow while holding native admission until match drains", async () => {
  const match = Promise.withResolvers();
  const entered = Promise.withResolvers();
  let nativeSignal;
  let competingReads = 0;
  const access = new Access(
    {
      matches({ signal, awaitDrain }) {
        nativeSignal = signal;
        assert.equal(awaitDrain, true);
        entered.resolve();
        return match.promise;
      },
      snapshot() {
        competingReads++;
        return [alpha];
      },
    },
    1000,
    { canDrainObservation: true },
  );
  const { controller, promise } = runController(["expect Alpha"], {
    read: async () => [alpha],
    matches: (target, signal) => access.observe("matches", target, signal),
  });
  await entered.promise;
  controller.stop();
  assert.equal((await promise).status, "STOPPED");
  assert.equal(controller.isRunning(), false);
  assert.equal(nativeSignal.aborted, true);
  assert.equal(access.observing, true);
  assert.equal(await access.run("snapshot"), null);
  assert.equal(competingReads, 0);
  match.resolve(true);
  await tick();
  assert.equal(access.observing, false);
  assert.deepEqual(await access.run("snapshot"), [alpha]);
});

test("F3 adapter deadline requests cancellation and never releases an unsettled lease", async () => {
  const operation = Promise.withResolvers();
  const abort = Promise.withResolvers();
  const access = new Access(
    {
      snapshot({ signal }) {
        signal.addEventListener("abort", abort.resolve, { once: true });
        return operation.promise;
      },
    },
    1,
    { canDrainObservation: true },
  );
  const pending = access.observe("snapshot");
  await abort.promise;
  assert.equal(access.observing, true);
  assert.equal(await access.observe("snapshot"), null);
  operation.resolve([alpha]);
  assert.equal(await pending, null);
  assert.equal(access.observing, false);
  const unsupported = new Access({
    snapshot: () => assert.fail("unverified drainage"),
  });
  assert.equal(await unsupported.observe("snapshot"), null);
});

test("F3 cancelled native press holds admission until the adapter drains", async () => {
  const operation = Promise.withResolvers();
  const aborted = Promise.withResolvers();
  let nativeSignal;
  let awaitDrain;
  let snapshots = 0;
  const access = new Access({
    press(options) {
      nativeSignal = options.signal;
      awaitDrain = options.awaitDrain;
      nativeSignal.addEventListener("abort", aborted.resolve, { once: true });
      return operation.promise;
    },
    snapshot() {
      snapshots++;
      return [alpha];
    },
  });
  const controller = new AbortController();
  const press = access.run("press", { signal: controller.signal });
  controller.abort();
  await aborted.promise;
  assert.equal(awaitDrain, true);
  assert.equal(nativeSignal.aborted, true);
  assert.equal(await access.run("snapshot"), null);
  assert.equal(snapshots, 0);
  operation.resolve(false);
  assert.equal(await press, null);
  assert.deepEqual(await access.run("snapshot"), [alpha]);
  assert.equal(snapshots, 1);
});

test("F3 macOS abort ignores a late worker response and awaits exit", async () => {
  const worker = new EventEmitter();
  const messages = [];
  worker.postMessage = (message) => messages.push(message);
  worker.terminate = () =>
    assert.fail("fixture exits before forced termination");
  const access = new Access(
    macAdapter(() => worker),
    1000,
    {
      canDrainObservation: true,
    },
  );
  const controller = new AbortController();
  const observation = access.observe("snapshot", {}, controller.signal);
  controller.abort();
  assert.equal(Atomics.load(messages[0].aborted, 0), 1);
  assert.equal(messages[1].method, "close");
  worker.emit("message", [alpha]);
  await tick();
  assert.equal(access.observing, true);
  worker.emit("exit", 0);
  assert.equal(await observation, null);
  assert.equal(access.observing, false);
});

test("F3 Windows abort requests helper termination and awaits close", async () => {
  const child = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdin.end = () => {};
  child.stdout = new EventEmitter();
  child.stdout.setEncoding = () => child.stdout;
  child.exitCode = null;
  let killed = 0;
  child.kill = () => ++killed;
  const access = new Access(
    createAdapter(() => child),
    1000,
    {
      canDrainObservation: true,
    },
  );
  const controller = new AbortController();
  const observation = access.observe("snapshot", {}, controller.signal);
  controller.abort();
  assert.equal(killed, 1);
  child.stdout.emit("data", "{}\n");
  child.emit("exit", 1);
  await tick();
  assert.equal(access.observing, true);
  child.exitCode = 1;
  child.emit("close", 1);
  assert.equal(await observation, null);
  assert.equal(access.observing, false);
});

test("F3 cancelled press keeps macOS worker and Windows helper leases through drainage", async () => {
  const worker = new EventEmitter();
  const messages = [];
  worker.postMessage = (message) => messages.push(message);
  worker.terminate = () =>
    assert.fail("worker should exit before forced termination");
  const nativeMac = macAdapter(() => worker);
  const initialSnapshot = nativeMac.snapshot({
    signal: new AbortController().signal,
  });
  worker.emit("message", [alpha]);
  await initialSnapshot;
  const macAccess = new Access({
    press: (options) => nativeMac.press(options),
    snapshot: () => [alpha],
  });
  const macAbort = new AbortController();
  const macPress = macAccess.run("press", { signal: macAbort.signal });
  macAbort.abort();
  assert.equal(messages[1].method, "press");
  assert.equal(messages[2].method, "close");
  assert.equal(await macAccess.run("snapshot"), null);
  worker.emit("exit", 0);
  assert.equal(await macPress, null);
  assert.deepEqual(await macAccess.run("snapshot"), [alpha]);

  const child = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdin.write = () => {};
  child.stdin.end = () => {};
  child.stdout = new EventEmitter();
  child.stdout.setEncoding = () => child.stdout;
  child.exitCode = null;
  child.kill = () => {};
  const nativeWindows = createAdapter(() => child);
  const window = "a".repeat(64);
  const control = {
    id: "b".repeat(64),
    role: "button",
    name: "Fixture button",
    x: 0,
    y: 0,
    width: 10,
    height: 10,
  };
  const windowsAccess = new Access({
    press: (options) => nativeWindows.press({ ...options, window, control }),
    snapshot: () => [alpha],
  });
  const windowsAbort = new AbortController();
  const windowsPress = windowsAccess.run("press", {
    signal: windowsAbort.signal,
  });
  windowsAbort.abort();
  assert.equal(await windowsAccess.run("snapshot"), null);
  child.exitCode = 1;
  child.emit("close", 1);
  assert.equal(await windowsPress, null);
  assert.deepEqual(await windowsAccess.run("snapshot"), [alpha]);
});
