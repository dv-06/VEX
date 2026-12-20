const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { Access } = require("../app/controls/platform");
const { collectProbe } = require("./fixtures/native-m3/probe-transport");

function mockChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.exitCode = null;
  child.kills = 0;
  child.kill = () => child.kills++;
  return child;
}

test("fixture probe accepts a bounded single frame only after successful close", async () => {
  const child = mockChild();
  const result = collectProbe(child, new AbortController().signal);
  child.stdout.emit("data", Buffer.from('{"status":"Ready'));
  child.stdout.emit("data", Buffer.from(' · marker-01 · 0"}\n'));
  child.emit("exit", 0);
  const pending = Symbol();
  assert.equal(await Promise.race([result, Promise.resolve(pending)]), pending);
  child.emit("close", 0);
  assert.deepEqual(await result, { status: "Ready · marker-01 · 0" });
});

test("fixture probe rejects excess, multiple, malformed and failed responses", async () => {
  for (const [data, code, kills] of [
    ["x".repeat(4097), 0, 1],
    ["{}\n{}\n", 0, 0],
    ["{}\n ", 0, 0],
    ["invalid\n", 0, 0],
    ["{}\n", 1, 0],
  ]) {
    const child = mockChild();
    const result = collectProbe(child, new AbortController().signal);
    child.stdout.emit("data", Buffer.from(data));
    child.emit("close", code);
    assert.equal(await result, null);
    assert.equal(child.kills, kills);
  }
});

test("cancelling a fixture probe holds the existing Access lease through child close", async () => {
  const child = mockChild();
  const controller = new AbortController();
  const access = new Access({
    fixtureSnapshot: ({ signal }) => collectProbe(child, signal),
    press: () => assert.fail("delivery while the probe is draining"),
  }, 1000, { canDrainObservation: true });
  const observation = access.observeFixture(controller.signal);
  controller.abort();
  child.stdout.emit("data", Buffer.from("{}\n"));
  child.emit("exit", 1);
  assert.equal(child.kills, 1);
  assert.equal(access.observing, true);
  assert.equal(await access.run("press"), null);
  child.emit("close", 1);
  assert.equal(await observation, null);
  assert.equal(access.observing, false);
});

test("broken stdout and a refused kill cannot release the probe before child close", async () => {
  const child = mockChild();
  const controller = new AbortController();
  child.kill = () => {
    throw Error("kill refused");
  };
  const result = collectProbe(child, controller.signal);
  child.stdout.emit("error", Error("broken pipe"));
  controller.abort();
  child.stdout.emit("data", Buffer.from('{"late":true}\n'));
  child.emit("exit", 0);
  const pending = Symbol();
  assert.equal(await Promise.race([result, Promise.resolve(pending)]), pending);
  child.emit("close", 0);
  assert.equal(await result, null);
  assert.equal(child.stdout.listenerCount("data"), 0);
});

test("pre-aborted collection rejects late output and invalid UTF-8 is refused", async () => {
  const cancelled = mockChild();
  const result = collectProbe(cancelled, AbortSignal.abort());
  assert.equal(cancelled.kills, 1);
  cancelled.stdout.emit("data", Buffer.from("{}\n"));
  cancelled.emit("close", 0);
  assert.equal(await result, null);

  const child = mockChild();
  const invalid = collectProbe(child, new AbortController().signal);
  child.stdout.emit(
    "data",
    Buffer.concat([
      Buffer.from('{"status":"'),
      Buffer.from([0xff]),
      Buffer.from('"}\n'),
    ]),
  );
  child.emit("close", 0);
  assert.equal(await invalid, null);
});

test("real offline child timeout settles only after the owned process closes", async () => {
  const { spawn } = require("node:child_process");
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    shell: false,
    stdio: ["ignore", "pipe", "ignore"],
    windowsHide: true,
  });
  const closed = new Promise((resolve) => child.once("close", resolve));
  const outcome = await collectProbe(child, AbortSignal.timeout(100));
  assert.equal(outcome, null);
  await closed;
  assert.notEqual(child.exitCode ?? child.signalCode, null);
});
