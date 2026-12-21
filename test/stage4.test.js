const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createInputLifecycle } = require("../app/controls/input-lifecycle");
const {
  displayIdentity,
  displaySource,
  focusGuard,
} = require("../app/controls/native-scope");
const { Access } = require("../app/controls/platform");
const { typeWindowsText } = require("../app/input-guard");
const { AgentExecutor } = require("../app/agent/executor");

const display = {
  id: 12,
  bounds: { x: -1000, y: 0, width: 1000, height: 800 },
  scaleFactor: 2,
  rotation: 0,
};
const expected = {
  processId: 421,
  window: "w1",
  control: "input1",
  editable: true,
  bounds: { ...display.bounds },
};

test("Stage 4 releases all tracked downs, including uncertain downs, and retries only failed releases", () => {
  for (let round = 0; round < 30; round++) {
    const calls = [];
    const input = createInputLifecycle();
    let failed = false;
    const error = new Error("down failed after delivery");
    assert.throws(
      () =>
        input.run((hold) => {
          hold(
            () => calls.push("ctrl down"),
            () => calls.push("ctrl up"),
          );
          hold(
            () => calls.push("shift down"),
            () => calls.push("shift up"),
          );
          hold(
            () => {
              calls.push("key down");
              throw error;
            },
            () => {
              calls.push("key up");
              if (!failed) {
                failed = true;
                throw Error("release failed");
              }
            },
          );
        }),
      error,
    );
    assert.deepEqual(calls, [
      "ctrl down",
      "shift down",
      "key down",
      "key up",
      "shift up",
      "ctrl up",
    ]);
    input.release();
    input.release();
    assert.equal(calls.at(-1), "key up");
    assert.equal(calls.length, 7);
  }
});

test("Stage 4 rejects process, window, focused control, secure-field and display changes", async () => {
  for (let round = 0; round < 30; round++) {
    for (const current of [
      null,
      { ...expected, processId: 22 },
      { ...expected, window: "modal" },
      { ...expected, control: "other field" },
      { ...expected, editable: false },
      { ...expected, bounds: { ...expected.bounds, x: -790 } },
    ]) {
      const authorize = focusGuard({
        expected,
        read: async () => current,
        requireControl: true,
        display: displayIdentity(display),
        getDisplay: () => displayIdentity(display),
      });
      await assert.rejects(authorize(), /changed/);
    }
    const authorize = (next) =>
      focusGuard({
        expected,
        read: async () => ({ ...expected }),
        requireControl: true,
        display: displayIdentity(display),
        getDisplay: () => displayIdentity(next),
      })();
    await authorize(display);
    await assert.rejects(
      authorize({ ...display, scaleFactor: 1.25 }),
      /changed/,
    );
    await assert.rejects(authorize({ ...display, id: 13 }), /changed/);
  }
});

test("Stage 4 capture rejects missing IDs, duplicate sources, Retina and topology changes", () => {
  const correct = { display_id: "12" };
  const other = { display_id: "11" };
  assert.equal(
    displaySource([other, correct], display, { ...display }),
    correct,
  );
  assert.equal(displaySource([other], display, display), null);
  assert.equal(displaySource([{ display_id: "" }], display, display), null);
  assert.equal(displaySource([correct, correct], display, display), null);
  assert.equal(
    displaySource([correct], display, { ...display, rotation: 90 }),
    null,
  );
  assert.equal(
    displaySource([correct], display, { ...display, scaleFactor: 1 }),
    null,
  );
});

test("Stage 4 external cancellation invalidates focus and stops Windows typing after foreground loss", async () => {
  for (let round = 0; round < 30; round++) {
    const abort = new AbortController();
    const access = new Access({
      async focus({ signal }) {
        abort.abort();
        assert.equal(signal.aborted, true);
        return expected;
      },
    });
    assert.equal(await access.run("focus", { signal: abort.signal }), null);
    const authorize = focusGuard({
      expected,
      read: async () => {
        assert.fail("cancelled operation started");
      },
      signal: abort.signal,
    });
    await assert.rejects(authorize(), /abort/i);
    let foreground = "window";
    const text = [];
    await assert.rejects(
      typeWindowsText(
        "AB",
        {
          active: () => foreground,
          type: (letter) => {
            text.push(letter);
          },
        },
        async () => {},
        async () => {
          foreground = round % 2 ? "modal" : null;
        },
      ),
      /target changed/,
    );
    assert.deepEqual(text, ["A"]);
  }
});

test("Stage 4 native input cannot use an ineligible focus or claim retained text from input delivery", async () => {
  let calls = 0;
  const step = {
    action: "type_text",
    args: { text: "fixture" },
    risk: "interactive",
  };
  const executor = new AgentExecutor({
    readNativeFocus: async () => ({ ...expected, editable: false }),
    runDesktopStep: async () => {
      calls++;
    },
  });
  await assert.rejects(
    executor.executeStep(step, { backend: "native" }),
    /no eligible focused/,
  );
  assert.equal(calls, 0);
  executor.readNativeFocus = async () => expected;
  executor.observe = async () => ({ frontmostApp: "Fixture" });
  executor.runDesktopStep = async (_step, opts) => {
    assert.equal(opts.nativeFocus, expected);
    calls++;
  };
  const attempt = await executor.executeStep(step, { backend: "native" });
  assert.match(attempt.outcome, /attempted/);
  assert.equal(attempt.valueVerified, undefined);
  assert.equal(attempt.observation.frontmostApp, "Fixture");
  assert.equal(calls, 1);
});

test("Stage 4 Windows launcher uses its adapter and leaves native delivery unverified", async () => {
  const attempts = [];
  const navigations = [];
  const executor = new AgentExecutor({
    platform: "win32",
    launchNativeApp: async (app) => attempts.push(app),
    capabilities: {
      hasBrowserBackend: () => false,
      navigate: async (...args) => navigations.push(args),
    },
    execFileFn: async () => assert.fail("Windows used the macOS launcher"),
  });
  const opened = await executor.executeStep(
    { action: "open_application", args: { app: "Notepad" } },
    { backend: "native" },
  );
  assert.match(opened.outcome, /Requested launch/);
  const destinations = [
    "https://example.test/",
    "https://example.test/redirect-to-private",
    "http://127.0.0.1:8080/",
    "http://localhost/",
    "http://192.168.1.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::1]/",
  ];
  for (const url of destinations) {
    for (const action of ["open_url", "navigate"]) {
      await assert.rejects(
        executor.executeStep({ action, args: { url } }, {}),
        /network egress boundary/,
      );
    }
  }
  await assert.rejects(
    executor.executeStep(
      {
        action: "open_url",
        args: { url: "https://example.test/", browser: "Brave" },
      },
      {},
    ),
    /network egress boundary/,
  );
  assert.deepEqual(navigations, []);
  assert.deepEqual(attempts, ["Notepad"]);
});

test("AgentExecutor blocks browser launch and native browser input without egress containment", async () => {
  let launches = 0;
  let inputs = 0;
  const executor = new AgentExecutor({
    platform: "win32",
    launchNativeApp: async () => launches++,
    readNativeFocus: async () => ({
      application: "Brave Browser",
      window: "window-1",
      control: "control-1",
      editable: true,
    }),
    runDesktopStep: async () => inputs++,
  });
  await assert.rejects(
    executor.executeStep(
      { action: "open_application", args: { app: "Brave" } },
      {},
    ),
    /network egress boundary/,
  );
  await assert.rejects(
    executor.executeStep(
      { action: "click", args: { x: 100, y: 100 } },
      { backend: "native" },
    ),
    /network egress boundary/,
  );
  await assert.rejects(
    executor.executeStep(
      { action: "press_key", args: { key: "ENTER" } },
      { backend: "native", activeApp: "Google Chrome" },
    ),
    /network egress boundary/,
  );
  assert.equal(launches, 0);
  assert.equal(inputs, 0);
  const macExecutor = new AgentExecutor({
    platform: "darwin",
    fsImpl: { existsSync: () => true },
    execFileFn: async () => assert.fail("browser launch must not dispatch"),
  });
  await assert.rejects(
    macExecutor.executeStep(
      { action: "open_application", args: { app: "Safari" } },
      {},
    ),
    /network egress boundary/,
  );
});
