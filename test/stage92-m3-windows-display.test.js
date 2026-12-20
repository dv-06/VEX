const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { test } = require("node:test");
const { BUILDS, TARGET } = require("../app/agent/native-fixture-contract");
const {
  createDiagnosticSession,
} = require("./fixtures/native-m3/diagnostic-session");
const {
  createWindowsDisplayBridge,
} = require("./fixtures/native-m3/windows-display-bridge");

const identity = {
  platform: "win32",
  ...BUILDS.win32,
  ...TARGET,
  sessionId: "session-01",
  process: { pid: 42, instanceId: "process-01" },
  window: { instanceId: "window-01" },
};
const scope = {
  pid: 42,
  hwnd: "61",
  creationFileTime: "134420000000000001",
  windowInstanceId: identity.window.instanceId,
  diskImageSha256: "b".repeat(64),
  windowsSession: 3,
  displayId: "display-1",
  display: { x: -1600, y: 0, width: 1600, height: 900 },
  bounds: { x: -1300, y: 200, width: 440, height: 160 },
};
const ticket = {
  launch: "launch-1",
  generation: 1,
  captureSequence: 1,
  observationId: "observation-1",
};
const marker = "marker-0123456789abcdef01234567";
const signal = () => new AbortController().signal;

function setup({ edit, raw, manual, timeoutMs, inputError } = {}) {
  let time = 100;
  let frameSequence = 0;
  let child, request;
  const nowUs = () => ++time;
  const bridge = createWindowsDisplayBridge({
    identity,
    scope,
    nowUs,
    timeoutMs,
    openReader(...args) {
      assert.deepEqual(args, []);
      child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stdin = new EventEmitter();
      child.exitCode = null;
      child.kills = 0;
      child.kill = () => {
        child.kills++;
      };
      child.stdin.end = (wire, done) => {
        assert.ok(Buffer.isBuffer(wire));
        assert.ok(wire.length <= 4096);
        const input = JSON.parse(wire.toString("utf8"));
        request = input;
        if (inputError) {
          queueMicrotask(() =>
            child.stdin.emit("error", new Error("stdin broken")),
          );
          return;
        }
        done();
        const endpoint = () => ({
          scope: structuredClone(scope),
          foreground: true,
          visible: true,
          minimized: false,
          cloaked: false,
        });
        const frame = {
          version: 1,
          captureId: input.captureId,
          sequence: input.sequence,
          observationId: input.observationId,
          capturedUs: nowUs(),
          frameSequence: ++frameSequence,
          before: endpoint(),
          after: endpoint(),
          crop: {
            source: "composited-display",
            width: 440,
            height: 160,
            byteLength: 440 * 160 * 4,
            sha256: "a".repeat(64),
          },
          visual: {
            sessionId: identity.sessionId,
            marker,
            status: `Ready · ${marker} · 0`,
            count: 0,
            unoccluded: true,
          },
        };
        if (!manual)
          queueMicrotask(() => {
            edit?.(frame);
            child.stdout.emit(
              "data",
              raw ?? Buffer.from(JSON.stringify(frame) + "\n"),
            );
            child.emit("close", 0);
          });
      };
      return child;
    },
  });
  return { bridge, nowUs, child: () => child, request: () => request };
}

test("fixed fixture request returns scoped display evidence only after close", async () => {
  const { bridge, request } = setup();
  const before = await bridge.capture(ticket, "before", signal());
  const after = await bridge.capture(ticket, "after", signal());
  assert.deepEqual(request().scope, scope);
  assert.equal(request().phase, "after");
  assert.equal(before.sample.status, `Ready · ${marker} · 0`);
  assert.equal(after.captured.frameSequence, 2);
  assert.equal(Object.hasOwn(after, "qualified"), false);
  assert.equal(Object.hasOwn(request(), "executable"), false);
});

test("rejects wrong or replaced process/window, session, geometry, hidden and minimized state", async () => {
  for (const edit of [
    (f) => f.before.scope.pid++,
    (f) => {
      f.after.scope.hwnd = "62";
    },
    (f) => {
      f.before.scope.creationFileTime = "134420000000000002";
    },
    (f) => {
      f.after.scope.windowInstanceId = "window-02";
    },
    (f) => {
      f.before.scope.diskImageSha256 = "c".repeat(64);
    },
    (f) => f.after.scope.windowsSession++,
    (f) => f.before.scope.display.width--,
    (f) => f.after.scope.bounds.x++,
    (f) => f.after.scope.bounds.width--,
    (f) => {
      f.before.visible = false;
    },
    (f) => {
      f.after.minimized = true;
    },
    (f) => {
      f.before.cloaked = true;
    },
    (f) => {
      f.after.foreground = false;
    },
  ]) {
    const { bridge } = setup({ edit });
    await assert.rejects(
      bridge.capture(ticket, "before", signal()),
      /window_scope/,
    );
  }
});

test("refuses stale frames, wrong tickets, premature after, and replay after close", async () => {
  const { bridge } = setup();
  await assert.rejects(
    bridge.capture(ticket, "after", signal()),
    /capture_replay/,
  );
  await bridge.capture(ticket, "before", signal());
  await assert.rejects(
    bridge.capture(ticket, "before", signal()),
    /capture_replay/,
  );
  await assert.rejects(
    bridge.capture({ ...ticket, observationId: "other" }, "after", signal()),
    /capture_replay/,
  );
  await bridge.capture(ticket, "after", signal());
  await assert.rejects(
    bridge.capture(ticket, "after", signal()),
    /capture_replay/,
  );
  await assert.rejects(
    bridge.capture({ ...ticket, launch: "other" }, "before", signal()),
    /launch_changed/,
  );
  for (const [edit, reason] of [
    [
      (f) => {
        f.capturedUs = 1;
      },
      /stale_frame/,
    ],
    [
      (f) => {
        f.capturedUs += 10000;
      },
      /stale_frame/,
    ],
    [
      (f) => {
        f.frameSequence = 0;
      },
      /stale_frame/,
    ],
    [
      (f) => {
        f.captureId = "other";
      },
      /frame_binding/,
    ],
    [
      (f) => {
        f.sequence++;
      },
      /frame_binding/,
    ],
  ]) {
    await assert.rejects(
      setup({ edit }).bridge.capture(ticket, "before", signal()),
      reason,
    );
  }
  const repeated = setup({
    edit: (f) => {
      f.frameSequence = 1;
    },
  }).bridge;
  await repeated.capture(ticket, "before", signal());
  await assert.rejects(
    repeated.capture(ticket, "after", signal()),
    /stale_frame/,
  );
});

test("refuses oversized crop, wrong source or fixture session, and uncertain visual state", async () => {
  for (const [edit, reason] of [
    [
      (f) => {
        f.crop.byteLength = 4194304;
      },
      /invalid_crop/,
    ],
    [
      (f) => {
        f.crop.source = "window-surface";
      },
      /invalid_crop/,
    ],
    [
      (f) => {
        f.crop.width++;
      },
      /invalid_crop/,
    ],
    [
      (f) => {
        f.visual.sessionId = "session-02";
      },
      /visual_state/,
    ],
    [
      (f) => {
        f.visual.unoccluded = false;
      },
      /visual_state/,
    ],
    [
      (f) => {
        f.visual.count = 1;
      },
      /visual_state/,
    ],
  ]) {
    await assert.rejects(
      setup({ edit }).bridge.capture(ticket, "before", signal()),
      reason,
    );
  }
  assert.throws(
    () =>
      createWindowsDisplayBridge({
        identity,
        scope: { ...scope, bounds: { ...scope.bounds, width: 1100 } },
        openReader() {},
      }),
    /rectangle/,
  );
});

test("refuses invalid UTF-8, malformed JSON, duplicate fields and oversized wire output", async () => {
  for (const raw of [
    Buffer.from([0xff, 0x0a]),
    Buffer.from("{oops}\n"),
    Buffer.from('{"version":1,"version":1}\n'),
    Buffer.alloc(4097, 65),
  ]) {
    await assert.rejects(
      setup({ raw }).bridge.capture(ticket, "before", signal()),
      /reader_refused/,
    );
  }
});

test("timeout, cancellation, broken pipes and helper refusal keep the lease through close", async () => {
  for (const mode of ["cancel", "timeout", "pipe", "refusal"]) {
    const { bridge, child } = setup({
      manual: true,
      timeoutMs: mode === "timeout" ? 5 : 500,
    });
    const controller = new AbortController();
    await assert.rejects(
      bridge.capture(ticket, "before", AbortSignal.abort()),
      /cancelled/,
    );
    const capture = bridge.capture(ticket, "before", controller.signal);
    const expected = assert.rejects(capture, {
      message:
        mode === "cancel"
          ? "cancelled"
          : mode === "timeout"
            ? "capture_timeout"
            : "reader_refused",
    });
    if (mode === "cancel") controller.abort();
    if (mode === "timeout")
      await new Promise((resolve) => setTimeout(resolve, 25));
    if (mode === "pipe") child().stdout.emit("error", new Error("pipe broken"));
    child().emit("exit", 1);
    await assert.rejects(
      bridge.capture(ticket, "after", signal()),
      /reader_pending/,
    );
    assert.equal(child().kills, mode === "refusal" ? 0 : 1);
    child().emit("close", 1);
    await expected;
    assert.equal(child().stdout.listenerCount("data"), 0);
    await assert.rejects(
      bridge.capture(ticket, "after", signal()),
      /capture_replay/,
    );
  }
});

test("existing diagnostic session detects contradiction between bridge and probe", async () => {
  const { bridge, nowUs } = setup();
  const diagnostics = createDiagnosticSession({
    identity,
    displayId: scope.displayId,
    generation: 1,
    nowUs,
    readVisible: async (abort, request, phase) =>
      (await bridge.capture(request, phase, abort)).sample,
    readProbe(request) {
      const different = "marker-0123456789abcdef01234568";
      return {
        identity,
        displayId: scope.displayId,
        foreground: true,
        visible: true,
        complete: true,
        enabled: true,
        matchCount: 1,
        baseline: {
          observationId: request.observationId,
          adapterGeneration: 1,
          captureSequence: request.captureSequence,
          captureStartUs: nowUs(),
          captureEndUs: nowUs(),
          sessionId: identity.sessionId,
          status: `Ready · ${different} · 0`,
          marker: different,
          count: 0,
        },
      };
    },
  });
  assert.deepEqual(await diagnostics.observe(signal()), {
    ok: false,
    reason: "independent_baseline",
  });
});

test("stdin pipe failure cannot turn a partial write into evidence or release the lease", async () => {
  const { bridge, child } = setup({ inputError: true, timeoutMs: 500 });
  const capture = bridge.capture(ticket, "before", signal());
  const refused = assert.rejects(capture, /reader_refused/);
  await Promise.resolve();
  assert.equal(child().kills, 1);
  child().stdout.emit("data", Buffer.from("{}\n"));
  child().emit("exit", 0);
  await assert.rejects(
    bridge.capture(ticket, "after", signal()),
    /reader_pending/,
  );
  child().emit("close", 0);
  await refused;
  assert.equal(child().stdin.listenerCount("error"), 0);
});

test("empty output and a crashed child are refused after close", async () => {
  for (const exit of [0, null]) {
    const { bridge, child } = setup({ manual: true });
    const operation = bridge.capture(ticket, "before", signal());
    const refused = assert.rejects(operation, /reader_refused/);
    if (exit === null) child().stdout.emit("data", Buffer.from('{"partial":'));
    child().emit("exit", exit);
    await assert.rejects(
      bridge.capture(ticket, "after", signal()),
      /reader_pending/,
    );
    child().emit("close", exit);
    await refused;
  }
});
