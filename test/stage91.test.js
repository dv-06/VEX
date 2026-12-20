const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { AgentController } = require("../app/agent/agent");
const {
  definitions,
  prepareSkill,
  skillStep,
  listDownloads,
} = require("../app/agent/skills");

const url = "https://fixture.test/report";
const snapshot = {
  snapshotId: 1,
  browserPid: 1,
  activeTargetId: "tab",
  frameId: "frame",
  loaderId: "doc",
  url,
  readyState: "complete",
  visibleText: "Report",
  elements: [],
};

test("Stage 9.1 registry rejects unsupported inputs and ambiguous options", () => {
  assert.deepEqual(
    definitions.map(({ id, version }) => [id, version]),
    [
      ["navigate", 1],
      ["select", 1],
      ["list", 1],
    ],
  );
  for (const command of [
    "skill navigate bad",
    "skill navigate file:///tmp",
    "skill navigate https://a:b@host.test",
    "skill list ../Downloads",
  ])
    assert.throws(() => prepareSkill(command, "win32"), /Blocked/);
  assert.throws(() => prepareSkill("skill list Downloads", "linux"), /Blocked/);
  const skill = prepareSkill(
    'skill select {"control":"Period","option":"Annual"}',
    "win32",
  );
  const element = {
    ref: "e1",
    name: "Period",
    tag: "select",
    visible: true,
    snapshotId: 1,
    options: [{ label: "Annual" }],
  };
  assert.equal(
    skillStep(skill, { ...snapshot, elements: [element] }).args.ref,
    "e1",
  );
  for (const bad of [
    { ...element, snapshotId: 0 },
    { ...element, options: [{ label: "Annual", disabled: true }] },
    { ...element, options: [{ label: "Annual" }, { label: "Annual" }] },
  ])
    assert.throws(
      () => skillStep(skill, { ...snapshot, elements: [bad] }),
      /Blocked/,
    );
});

test(
  "Stage 9.1 uses one approved controller attempt and requires fresh readback",
  { skip: !["darwin", "win32"].includes(process.platform) },
  async () => {
    for (const effect of [
      "verified",
      "redirect",
      "cancel",
      "wrong-tab",
      "timeout",
    ]) {
      let reads = 0;
      let dispatched = 0;
      const executor = {
        capabilities: { hasBrowserBackend: () => true },
        async observe(context) {
          context.lastBrowserSnapshot = {
            ...snapshot,
            snapshotId: ++reads,
            activeTargetId:
              reads > 1 && effect === "wrong-tab" ? "other" : "tab",
            url:
              reads === 1
                ? "https://fixture.test/"
                : effect === "redirect"
                  ? "https://other.test/"
                  : url,
          };
        },
        async executeControlledStep(_, __, ___, dispatch) {
          if (
            !(await this.requestApproval({
              reason: "fixture",
              details: "fixture",
            }))
          )
            throw Error("Blocked: denied");
          await dispatch();
          dispatched++;
          if (effect === "timeout")
            throw Error("Blocked: fixture navigation timeout");
          return { outcome: "Fixture requested navigation" };
        },
      };
      const controller = new AgentController({
        executor,
        planner: { createPlan: () => assert.fail("planner") },
        decisionCoordinator: { start: () => assert.fail("model") },
        memoryBudget: { canInfer: () => assert.fail("inference") },
      });
      let resolve;
      const tokenReady = new Promise((r) => {
        resolve = r;
      });
      controller.state.on("update", ({ current }) => {
        if (current?.approvalPending?.token)
          resolve(current.approvalPending.token);
      });
      const task = controller.runTask("skill navigate " + url);
      const token = await tokenReady;
      assert.equal(controller.resolveApproval(true, "wrong"), false);
      if (effect === "cancel") controller.stop();
      else assert.equal(controller.resolveApproval(true, token), true);
      assert.equal(controller.resolveApproval(true, token), false);
      if (effect === "timeout")
        await assert.rejects(task, /fixture navigation timeout/);
      else
        assert.equal(
          (await task).status === "COMPLETED",
          effect === "verified",
        );
      assert.equal(dispatched, effect === "cancel" ? 0 : 1);
      assert.equal(controller.journal.read().length, 1);
      if (["redirect", "wrong-tab", "timeout"].includes(effect))
        assert.equal(controller.journal.unresolved().length, 1);
    }
  },
);

test("Stage 9.1 Downloads listing is bounded, read-only and rejects symlinks", async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "vex91-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const root = path.join(home, "Downloads");
  const abort = new AbortController();
  await assert.rejects(listDownloads(fs, abort.signal, home), {
    code: "ENOENT",
  });
  await fs.mkdir(root);
  await fs.writeFile(path.join(root, "report.txt"), "fixture");
  await fs.symlink(path.join(root, "report.txt"), path.join(root, "link"));
  const output = await listDownloads(fs, abort.signal, home);
  assert.deepEqual(output.entries, [{ name: "report.txt", type: "file" }]);
  assert.equal(
    await fs.readFile(path.join(root, "report.txt"), "utf8"),
    "fixture",
  );
  await Promise.all(
    Array.from({ length: 101 }, (_, i) =>
      fs.writeFile(path.join(root, i + ".txt"), ""),
    ),
  );
  assert.equal(
    (await listDownloads(fs, abort.signal, home)).entries.length,
    100,
  );
  await fs.rename(root, path.join(home, "other"));
  await fs.symlink(path.join(home, "other"), root);
  await assert.rejects(
    listDownloads(fs, abort.signal, home),
    /physical directory/,
  );
  abort.abort();
  await assert.rejects(listDownloads(fs, abort.signal, home), {
    name: "AbortError",
  });
});

test("Stage 9.1 option completion uses fresh selected-option readback", () => {
  const { OutcomeMonitor, Outcome } = require("../app/agent/outcome-monitor");
  const monitor = new OutcomeMonitor();
  const target = {
    name: "Period",
    tag: "select",
    visible: true,
    disabled: false,
    options: [{ label: "Annual" }, { label: "Quarterly" }],
  };
  const input = {
    skill: { capability: "browser", id: "select" },
    before: snapshot,
    target,
    step: { action: "select_option", args: { option: "Annual" } },
    result: { valueVerified: true },
  };
  assert.equal(monitor.classify(input), Outcome.UNCERTAIN);
  for (const [index, result] of [
    [0, Outcome.SUCCESS],
    [1, Outcome.FAILURE],
  ]) {
    assert.equal(
      monitor.classify({
        ...input,
        after: {
          ...snapshot,
          snapshotId: 2,
          elements: [{ ...target, selectedIndex: index }],
        },
      }),
      result,
    );
  }
});

test(
  "Stage 9.1 controller lists files through the read-only executor without a model",
  { skip: !["darwin", "win32"].includes(process.platform) },
  async (t) => {
    const { AgentExecutor } = require("../app/agent/executor");
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "vex91-"));
    t.after(() => fs.rm(home, { recursive: true, force: true }));
    await fs.mkdir(path.join(home, "Downloads"));
    await fs.writeFile(path.join(home, "Downloads", "fixture.txt"), "fixture");
    const executor = new AgentExecutor({
      fsImpl: {
        promises: {
          ...fs,
          realpath: (candidate) =>
            fs.realpath(candidate === os.homedir() ? home : candidate),
        },
      },
    });
    const controller = new AgentController({
      executor,
      decisionCoordinator: { start: () => assert.fail("model") },
    });
    const result = await controller.runTask("skill list Downloads");
    assert.equal(result.status, "COMPLETED");
    assert.deepEqual(result.output.entries, [
      { name: "fixture.txt", type: "file" },
    ]);
    const [attempt] = controller.journal.read();
    assert.equal(attempt.dispatchState, "read_only");
    assert.equal(attempt.verificationState, "VERIFIED_SUCCESS");
  },
);

test("Stage 9.1 CDP navigation rejects a changed approved document before delivery", async () => {
  const { BrowserCDPBackend } = require("../app/agent/browser-cdp");
  const browser = new BrowserCDPBackend();
  browser.lastSnapshot = snapshot;
  browser.browserPid = snapshot.browserPid;
  browser.activeTargetId = snapshot.activeTargetId;
  browser.ensureStarted = async () => {};
  browser.send = async (method) => {
    assert.equal(method, "Page.getFrameTree");
    return {
      frameTree: { frame: { id: snapshot.frameId, loaderId: "other", url } },
    };
  };
  await assert.rejects(
    browser.navigate(url, { boundSnapshot: snapshot }),
    /scope changed/,
  );
});

test("Stage 9.1 rejects a reparse root and ignores link entries without requiring symlink creation", async () => {
  const home = path.resolve("synthetic-home");
  const root = path.join(home, "Downloads");
  const signal = new AbortController().signal;
  const dir = { dev: 1, ino: 2, isDirectory: () => true, isSymbolicLink: () => false };
  const filesystem = {
    realpath: async (candidate) => candidate === root ? path.join(home, "redirected") : candidate,
    lstat: async () => dir,
    opendir: async () => assert.fail("redirected Downloads must never be opened"),
  };
  await assert.rejects(listDownloads(filesystem, signal, home), /physical directory/);
  await assert.rejects(listDownloads({
    ...filesystem,
    realpath: async (candidate) => candidate,
    lstat: async () => ({ ...dir, isSymbolicLink: () => true }),
  }, signal, home), /physical directory/);

  let closed = false;
  const entries = [
    { name: "link", isFile: () => false },
    { name: "report.txt", isFile: () => true },
  ];
  const result = await listDownloads({
    ...filesystem,
    realpath: async (candidate) => candidate,
    opendir: async (candidate) => {
      assert.equal(candidate, root);
      return {
        read: async () => entries.shift() ?? null,
        close: async () => { closed = true; },
      };
    },
  }, signal, home);
  assert.deepEqual(result.entries, [{ name: "report.txt", type: "file" }]);
  assert.equal(closed, true);
});
