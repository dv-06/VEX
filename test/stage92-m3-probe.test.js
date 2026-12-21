const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Access } = require("../app/controls/platform");
const { collectProbe } = require("./fixtures/native-m3/probe-transport");
const {
  resolvePinnedProbe,
  validMacEvidence,
} = require("../scripts/run-stage9-probe");

function macEvidence() {
  const marker = "marker-" + "a".repeat(24);
  return {
    pid: 77,
    launchedAt: 1766000000,
    session: "session-123e4567-e89b-12d3-a456-426614174000",
    status: `Ready · ${marker} · 0`,
    marker,
    count: 0,
    matchCount: 1,
    windowMatchCount: 1,
    windowID: 591862,
    windowBounds: { x: 10, y: 20, width: 440, height: 160 },
    displayUUID: "123e4567-e89b-12d3-a456-426614174000",
    surfaceSource: "fixture-window",
    surfaceWidth: 440,
    surfaceHeight: 160,
    surfaceSHA256: "a".repeat(64),
    accessWindowMatchedTwice: true,
    targetMatchedTwice: true,
    elapsedUs: 120000,
  };
}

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
  const access = new Access(
    {
      fixtureSnapshot: ({ signal }) => collectProbe(child, signal),
      press: () => assert.fail("delivery while the probe is draining"),
    },
    1000,
    { canDrainObservation: true },
  );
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

test("macOS probe contract requires exact AX identity and one fixture-window digest", () => {
  assert.equal(validMacEvidence(macEvidence()), true);
  for (const edit of [
    (evidence) => delete evidence.displayUUID,
    (evidence) => {
      evidence.windowMatchCount = 2;
    },
    (evidence) => {
      evidence.surfaceSource = "composed-display";
    },
    (evidence) => {
      evidence.surfaceSHA256 = "not-a-digest";
    },
    (evidence) => {
      evidence.elapsedUs = 500001;
    },
    (evidence) => {
      evidence.unoccluded = true;
    },
  ]) {
    const evidence = macEvidence();
    edit(evidence);
    assert.equal(validMacEvidence(evidence), false);
  }
});

test(
  "macOS process identity gate rejects stale and mismatched evidence",
  { skip: process.platform !== "darwin" },
  () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "vex-process-identity-"),
    );
    try {
      const binary = path.join(root, "process-identity-tests");
      const compiled = spawnSync(
        "swiftc",
        [
          "-swift-version",
          "6",
          "-warnings-as-errors",
          "-parse-as-library",
          "test/fixtures/native-m3/macos/probe/process-identity.swift",
          "test/fixtures/native-m3/macos/probe/process-identity-tests.swift",
          "-o",
          binary,
        ],
        { encoding: "utf8", timeout: 30000 },
      );
      assert.equal(compiled.status, 0, compiled.stderr);
      const result = spawnSync(binary, [], {
        encoding: "utf8",
        timeout: 5000,
      });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /macOS process identity gate tests passed/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

test("probe executable pin rejects tampering and symbolic-link substitution", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vex-stage9-probe-"));
  const probe = path.join(root, "VexFixtureAXProbe");
  const payload = path.join(root, "payload");
  const contents = Buffer.from("pinned diagnostic probe");
  const pin = createHash("sha256").update(contents).digest("hex");
  try {
    fs.writeFileSync(probe, contents, { mode: 0o700 });
    assert.deepEqual(resolvePinnedProbe(probe, pin, "VexFixtureAXProbe"), {
      path: fs.realpathSync.native(probe),
      sha256: pin,
    });
    assert.equal(
      resolvePinnedProbe(probe, "0".repeat(64), "VexFixtureAXProbe"),
      null,
    );
    fs.unlinkSync(probe);
    fs.writeFileSync(payload, contents, { mode: 0o700 });
    fs.symlinkSync(payload, probe);
    assert.equal(resolvePinnedProbe(probe, pin, "VexFixtureAXProbe"), null);
  } finally {
    if (fs.existsSync(probe)) fs.unlinkSync(probe);
    if (fs.existsSync(payload)) fs.unlinkSync(payload);
    fs.rmdirSync(root);
  }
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
