const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { test } = require("node:test");
const {
  createWindowSurfaceReader,
} = require("./fixtures/native-m3/window-surface-reader");

const scope = {
  pid: 77,
  creationFileTime: "134422491758655835",
  hwnd: "591862",
  windowsSession: 3,
};
const geometry = { monitor: "65537", x: -400, y: 10, width: 440, height: 160 };
const ticket = {
  launch: "launch-1",
  observationId: "observation-1",
  generation: 1,
  captureSequence: 1,
};
const signal = () => new AbortController().signal;

function setup(edit) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stdin = new EventEmitter();
  child.exitCode = null;
  child.kills = 0;
  child.kill = () => {
    child.kills++;
  };
  child.stdin.end = (request, done) => {
    const match =
      /^([a-f0-9]{32}) 77 134422491758655835 591862 3 65537 -400 10 440 160\n$/.exec(
        request.toString("ascii"),
      );
    assert.ok(match);
    done();
    const frame = {
      source: "window-surface",
      nonce: match[1],
      ...scope,
      width: 440,
      height: 160,
      captureQpc100ns: "5551234",
      sha256: "a".repeat(64),
    };
    edit?.(frame);
    child.stdout.emit("data", Buffer.from(JSON.stringify(frame) + "\n"));
  };
  return {
    child,
    read: createWindowSurfaceReader({ ...scope, ...geometry }, (...args) => {
      assert.deepEqual(args, []);
      return child;
    }),
  };
}

test("window helper returns surface evidence after owned close only, once per reader", async () => {
  const { child, read } = setup();
  const pending = read(ticket, signal());
  const waiting = Symbol();
  assert.equal(
    await Promise.race([pending, Promise.resolve(waiting)]),
    waiting,
  );
  child.emit("close", 0);
  const evidence = await pending;
  assert.deepEqual(evidence.ticket, ticket);
  assert.equal(evidence.surface.source, "window-surface");
  assert.equal(Object.hasOwn(evidence.surface, "unoccluded"), false);
  assert.equal(Object.hasOwn(evidence, "qualified"), false);
  await assert.rejects(read(ticket, signal()), /consumed/);
});

test("window helper rejects substitutions, oversized metadata and display claims", async () => {
  for (const edit of [
    (f) => {
      f.nonce = "0".repeat(32);
    },
    (f) => f.pid++,
    (f) => {
      f.creationFileTime = "134422491758655836";
    },
    (f) => {
      f.hwnd = "591863";
    },
    (f) => f.windowsSession++,
    (f) => {
      f.width = 1025;
    },
    (f) => {
      f.height = 0;
    },
    (f) => {
      f.captureQpc100ns = "0";
    },
    (f) => {
      f.source = "composited-display";
    },
    (f) => {
      f.unoccluded = true;
    },
  ]) {
    const { child, read } = setup(edit);
    const pending = assert.rejects(read(ticket, signal()), /refused/);
    child.emit("close", 0);
    await pending;
  }
});

test("window helper cancellation holds settlement through close and cannot replay", async () => {
  const controller = new AbortController();
  const { child, read } = setup();
  await assert.rejects(read(ticket, AbortSignal.abort()), /abort/i);
  const pending = read(ticket, controller.signal);
  controller.abort();
  assert.equal(child.kills, 1);
  const waiting = Symbol();
  assert.equal(
    await Promise.race([pending, Promise.resolve(waiting)]),
    waiting,
  );
  const refused = assert.rejects(pending, /abort/i);
  child.emit("close", 1);
  await refused;
  await assert.rejects(read(ticket, signal()), /consumed/);
});

test("window helper timeout reports the last bounded transport phase", async () => {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stdin = new EventEmitter();
  child.exitCode = null;
  child.kills = 0;
  child.kill = () => {
    child.kills++;
    setImmediate(() => child.emit("close", null));
  };
  child.stdin.end = (_request, done) => done();
  const read = createWindowSurfaceReader(
    { ...scope, ...geometry },
    () => child,
  );
  await assert.rejects(
    read(ticket, signal()),
    /timed out at waiting-for-helper-response after \d+ ms/,
  );
  assert.equal(child.kills, 1);
});

test("collector command binds only the fixed fixture arguments and probe observation", async () => {
  const {
    runSurfaceCommand,
  } = require("./fixtures/native-m3/window-surface-reader");
  const observation = "460e97a9-8c35-40f5-94c8-6e5a6cf40607";
  const argv = [
    "--fixture-surface-v1",
    "77",
    scope.creationFileTime,
    scope.hwnd,
    "3",
    geometry.monitor,
    "-400",
    "10",
    "440",
    "160",
    observation,
  ];
  const result = await runSurfaceCommand(argv, (enrolled) => {
    assert.deepEqual(enrolled, { ...scope, ...geometry });
    return async (issued, abort) => {
      assert.equal(abort.aborted, false);
      return issued;
    };
  });
  assert.deepEqual(result, {
    launch: "launch-" + observation,
    observationId: "observation-" + observation,
    generation: 1,
    captureSequence: 1,
  });
  for (const invalid of [
    [],
    [...argv, "other.exe"],
    argv.with(0, "--arbitrary"),
    argv.with(10, "stale"),
  ]) {
    await assert.rejects(
      runSurfaceCommand(invalid, () =>
        assert.fail("unexpected helper construction"),
      ),
      /invalid/i,
    );
  }
});
