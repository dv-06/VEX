const assert = require("node:assert/strict");
const { test } = require("node:test");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, rmSync, readFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { AgentController } = require("../app/agent/agent");
const { AgentExecutor } = require("../app/agent/executor");
const {
  AttemptJournal,
  createAttempt,
  EvidenceVerifier,
  transition,
} = require("../app/agent/action-lifecycle");
const { Outcome, OutcomeMonitor } = require("../app/agent/outcome-monitor");
const { VexStore } = require("../app/ai/store");

const textStep = {
  action: "type_text",
  risk: "interactive",
  args: { text: "fixture" },
};
const sensitive = {
  ...textStep,
  risk: "sensitive",
  description: "Sensitive fixture",
};
const draft = (steps) => ({ createPlan: async () => ({ steps }) });
const turn = () => new Promise((resolve) => setImmediate(resolve));
const driver = (send) => new AgentExecutor({ runDesktopStep: send });
const pending = (controller) =>
  new Promise((resolve) => {
    const listener = ({ current }) => {
      if (current?.approvalPending && current.status === "AWAITING_APPROVAL") {
        controller.off("update", listener);
        resolve(current.approvalPending.token);
      }
    };
    controller.on("update", listener);
  });

test("Stage 3 guards state transitions and generates unique attempt identities", () => {
  const ids = new Set();
  for (let i = 0; i < 30; i++) {
    const a = createAttempt(
      "task",
      0,
      "type_text",
      null,
      "native",
      "win32",
      "interactive",
    );
    assert.throws(
      () => transition(a, "dispatch_intent"),
      /Invalid action transition/,
    );
    const verified = transition(transition(a, "policy_checked"), "verified");
    const sent = transition(verified, "dispatch_intent");
    const observed = transition(sent, "observing");
    assert.equal(transition(observed, "settled").phase, "settled");
    ids.add(a.actionId);
    ids.add(a.attemptId);
  }
  assert.equal(ids.size, 60);
});

test("Stage 3 deterministic verifier distinguishes matching, conflicting and missing targets", async () => {
  const verifier = new EvidenceVerifier();
  const request = {
    objective: "Find fixture",
    backend: "browser",
    step: { action: "click_element", args: { ref: "e1" } },
    target: { ref: "e1", visible: true },
    observation: {},
  };
  for (let i = 0; i < 30; i++) {
    for (const [overrides, decision] of [
      [{}, "APPROVE"],
      [{ target: { ref: "e2" } }, "REJECT"],
      [{ target: { ref: "e1", ambiguous: true } }, "REJECT"],
      [{ observation: { captchaDetected: true } }, "REJECT"],
      [{ target: null }, "UNCERTAIN"],
    ]) {
      assert.equal(
        (await verifier.verify({ ...request, ...overrides })).decision,
        decision,
      );
    }
  }
});

test("Stage 3 verifier vetoes dispatch and every new proposal requires review", async () => {
  for (let i = 0; i < 30; i++) {
    for (const veto of ["REJECT", "UNCERTAIN"]) {
      let reviews = 0,
        sends = 0;
      const controller = new AgentController({
        planner: draft([{ action: "wait", args: { ms: 1 } }, textStep]),
        executor: {
          async executeStep() {
            sends++;
          },
        },
        verifier: {
          async verify(proposal) {
            assert.equal(proposal.objective, "fixture");
            return { decision: reviews++ === 0 ? "APPROVE" : veto };
          },
        },
      });
      await assert.rejects(controller.runTask("fixture"), /verifier/);
      assert.equal(reviews, 2);
      assert.equal(sends, 1);
      const attempt = controller.getSnapshot().current.steps[1].attempt;
      assert.equal(attempt.verifierDecision, veto);
      assert.equal(attempt.dispatchState, "not_dispatched");
    }
  }
});

test("Stage 3 outcome monitor distinguishes retained values, failure and uncertain evidence", () => {
  const monitor = new OutcomeMonitor();
  const url = "https://example.test/options";
  const before = { snapshotId: 1, activeTargetId: "tab", url };
  const step = { action: "select_option", args: { option: "Blue" } };
  const target = { name: "Color" };
  const control = {
    tag: "select",
    name: "Color",
    visible: true,
    options: [{ label: "Red" }, { label: "Blue" }],
    selectedIndex: 1,
  };
  const after = { ...before, snapshotId: 2, elements: [control] };
  for (let i = 0; i < 30; i++) {
    const classify = (snapshot) =>
      monitor.classify({
        step,
        target,
        before,
        after: snapshot,
        result: { valueVerified: true },
      });
    assert.equal(classify(after), Outcome.SUCCESS);
    assert.equal(
      classify({ ...after, elements: [{ ...control, selectedIndex: 0 }] }),
      Outcome.FAILURE,
    );
    assert.equal(classify(null), Outcome.UNCERTAIN);
    assert.equal(classify({ ...after, snapshotId: 1 }), Outcome.UNCERTAIN);
    assert.equal(
      classify({ ...after, activeTargetId: "other" }),
      Outcome.UNCERTAIN,
    );
    assert.equal(
      classify({
        ...after,
        elements: [control, { ...control, selectedIndex: 0 }],
      }),
      Outcome.UNCERTAIN,
    );
    assert.equal(
      monitor.classify({
        step: { action: "click_element" },
        before,
        after,
        result: { changed: true },
      }),
      Outcome.UNCERTAIN,
    );
  }
});

test("Stage 3 stops cancellation in planning, verification and immediately before input", async () => {
  for (let i = 0; i < 30; i++) {
    for (const phase of ["planning", "verification", "dispatch_intent"]) {
      let sends = 0;
      const controller = new AgentController({
        planner:
          phase === "planning"
            ? { createPlan: () => new Promise(() => {}) }
            : draft([textStep]),
        verifier: {
          verify: () =>
            phase === "verification"
              ? new Promise(() => {})
              : { decision: "APPROVE" },
        },
        executor: driver(async () => {
          sends++;
        }),
      });
      if (phase === "dispatch_intent")
        controller.on("update", ({ current }) => {
          if (
            current.status !== "STOPPED" &&
            current.steps[0]?.attempt?.phase === phase
          )
            controller.stop();
        });
      const task = controller.runTask("fixture");
      if (phase !== "dispatch_intent") {
        await turn();
        controller.stop();
      }
      assert.equal((await task).status, "STOPPED");
      assert.equal(sends, 0);
    }
  }
});

test("Stage 3 consumes approval once and invalidates it on target, argument and pause changes", async () => {
  for (let i = 0; i < 30; i++) {
    for (const change of ["none", "argument", "target", "pause"]) {
      let sends = 0;
      const executor = driver(async () => {
        sends++;
      });
      const original = executor.executeControlledStep.bind(executor);
      executor.executeControlledStep = (step, ctx, signal, gate) => {
        const request = executor.requestApproval;
        executor.requestApproval = async (...args) => {
          const ok = await request(...args);
          if (change === "argument") step.args.text = "changed";
          if (change === "target") ctx.lastBrowserSnapshot = { snapshotId: 7 };
          return ok;
        };
        return original(step, ctx, signal, gate);
      };
      const controller = new AgentController({
        planner: draft([sensitive]),
        executor,
      });
      const tokenReady = pending(controller);
      const task = controller.runTask("fixture");
      const token = await tokenReady;
      if (change === "pause") controller.pause();
      assert.equal(controller.resolveApproval(true, token), change !== "pause");
      assert.equal(controller.resolveApproval(true, token), false);
      if (change === "none") await task;
      else await assert.rejects(task, /cancelled|changed/i);
      assert.equal(sends, change === "none" ? 1 : 0);
    }
  }
});

test("Stage 3 rejects expired approval and model approval alone sends no sensitive input", async () => {
  let sends = 0;
  const controller = new AgentController({
    planner: draft([sensitive]),
    executor: driver(async () => {
      sends++;
    }),
    verifier: { verify: () => ({ decision: "APPROVE" }) },
    approvalTimeoutMs: 5,
  });
  const tokenReady = pending(controller);
  const task = controller.runTask("fixture");
  const rejected = assert.rejects(task, /cancelled/);
  const token = await tokenReady;
  await delay(15);
  assert.equal(controller.resolveApproval(true, token), false);
  await rejected;
  assert.equal(sends, 0);
});

test("Stage 3 retains timeout and cancelled delivery, and rejects a duplicate", async () => {
  for (let i = 0; i < 30; i++) {
    let sends = 0;
    const controller = new AgentController({
      planner: draft([textStep, textStep]),
      executor: driver(async () => {
        sends++;
      }),
    });
    await assert.rejects(
      controller.runTask("fixture"),
      /already has a dispatch attempt/,
    );
    assert.equal(sends, 1);
    assert.equal(controller.journal.unresolved().length, 1);
  }
  for (const cancel of [true, false]) {
    let controller;
    let sends = 0;
    controller = new AgentController({
      planner: draft([textStep]),
      executor: {
        async executeStep(_step, _ctx, signal) {
          sends++;
          if (cancel) controller.stop();
          await delay(35, undefined, { signal });
        },
      },
      perActionTimeoutMs: 10,
    });
    if (cancel)
      assert.equal((await controller.runTask("fixture")).status, "STOPPED");
    else await assert.rejects(controller.runTask("fixture"), /abort|timeout/i);
    assert.equal(sends, 1);
    assert.equal(controller.journal.unresolved()[0].phase, "uncertain");
  }
});

test("Stage 3 crash leaves a SQLite dispatch intent and restart never replays it", async () => {
  const directory = mkdtempSync(join(tmpdir(), "vex-stage3-"));
  const db = join(directory, "fixture.sqlite");
  const sideEffect = join(directory, "dispatch.log");
  try {
    const child = spawnSync(
      process.execPath,
      [
        "-e",
        `
      const { AgentController } = require(${JSON.stringify(require.resolve("../app/agent/agent"))});
      const { VexStore } = require(${JSON.stringify(require.resolve("../app/ai/store"))});
      const store = new VexStore(process.argv[1]);
      new AgentController({
        store, planner: { createPlan: async () => ({ steps: [${JSON.stringify(textStep)}] }) },
        executor: { executeStep() {
          require("node:fs").appendFileSync(process.argv[2], "dispatch\\n");
          process.exit(73);
        } },
      }).runTask("fixture").catch(() => process.exit(74));
    `,
        db,
        sideEffect,
      ],
      { timeout: 5000 },
    );
    assert.equal(child.status, 73, child.stderr?.toString());
    const store = new VexStore(db);
    try {
      const journal = new AttemptJournal(store);
      assert.equal(journal.unresolved()[0].phase, "dispatch_intent");
      let sends = 0,
        observations = 0;
      const build = () =>
        new AgentController({
          store,
          planner: draft([textStep]),
          executor: {
            async observe() {
              observations++;
              return { snapshotId: 1 };
            },
            async executeStep() {
              sends++;
            },
          },
        });
      const first = build();
      const firstApproval = pending(first);
      const blocked = assert.rejects(
        first.runTask("fixture"),
        /manual outcome review/,
      );
      const oldToken = await firstApproval;
      assert.equal(first.resolveApproval(false, oldToken), true);
      await blocked;
      const second = build();
      const secondApproval = pending(second);
      const reviewed = assert.rejects(
        second.runTask("fixture"),
        /attempts reviewed/,
      );
      const token = await secondApproval;
      assert.equal(second.resolveApproval(true, oldToken), false);
      assert.equal(second.resolveApproval(true, token), true);
      await reviewed;
      assert.equal(observations, 2);
      assert.equal(sends, 0);
      assert.equal(readFileSync(sideEffect, "utf8"), "dispatch\n");
      assert.equal(journal.unresolved().length, 0);
    } finally {
      store.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
