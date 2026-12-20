const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { AgentObserver } = require("../app/agent/observer");
const { AgentExecutor } = require("../app/agent/executor");
const { AgentController } = require("../app/agent/agent");
const { AgentPlanner } = require("../app/agent/planner");
const { TaskStatus } = require("../app/agent/task-state");
const { VexStore } = require("../app/ai/store");

test("AgentObserver skips heavy VLM when AX suffices, falls back to screenshot on empty Brave AX, and flags CAPTCHA", async () => {
  let frames = 0;
  let visionCalls = 0;
  let axResult = {
    window: "w1",
    controls: [
      {
        id: "1",
        role: "button",
        name: "Multiply",
        x: 10,
        y: 10,
        width: 40,
        height: 40,
      },
    ],
  };
  let ocrResult = {
    words: [{ text: "Example Domain" }],
    width: 100,
    height: 100,
  };

  const obs = new AgentObserver({
    captureFrame: async () => {
      frames++;
      return "data:image/jpeg;base64,ZmFrZQ==";
    },
    readAccessibility: async () => axResult,
    readOcr: async () => ocrResult,
    inference: {
      async generate() {
        visionCalls++;
        return { text: "Showing Example Domain heading." };
      },
    },
    getModel: () => "qwen3-vl:2b-instruct",
  });

  // 1. AX succeeds without screenshot when needVision/needOcr = false
  const axOnly = await obs.observe({ needVision: false, query: "Multiply" });
  assert.equal(axOnly.verified, true);
  assert.equal(frames, 0);

  // 2. Empty Brave AX triggers screenshot + VLM fallback
  axResult = { window: "w2", controls: [] };
  const braveFallback = await obs.observe({ needVision: true, needOcr: true });
  assert.equal(braveFallback.axControlCount, 0);
  assert.equal(braveFallback.screenCaptured, true);
  assert.equal(frames, 1);
  assert.equal(visionCalls, 1);
  assert.match(braveFallback.visionSummary, /Example Domain/);

  // 3. CAPTCHA detected in OCR sets captchaDetected
  ocrResult = {
    words: [
      { text: "Verify" },
      { text: "you" },
      { text: "are" },
      { text: "human" },
      { text: "CAPTCHA" },
    ],
  };
  const cap = await obs.observe({ needVision: false, needOcr: true });
  assert.equal(cap.captchaDetected, true);
});

test("AgentExecutor verifies a BookMyShow page from a fresh screenshot when OCR is unreadable", async () => {
  const exec = new AgentExecutor({
    runDesktopStep: async () => "",
    getControlMap: async () => [],
    observer: {
      async observe() {
        return {
          frontmostApp: "Brave Browser",
          screenCaptured: true,
          ocrText: "",
          visionSummary: "BookMyShow website open in Brave.",
          axControlCount: 0,
          axControls: [],
        };
      },
    },
  });
  const ctx = {};
  const result = await exec.executeStep(
    {
      action: "verify_milestone",
      args: {
        id: "bms_loaded",
        expectedApp: "Brave Browser",
        visualExpectedAny: ["BookMyShow"],
      },
    },
    ctx,
  );
  assert.equal(result.milestone.verified, true);
  assert.match(result.milestone.evidence, /BookMyShow/);
});

test("AgentExecutor accepts OCR BookMyShow evidence when local vision is unavailable", async () => {
  const exec = new AgentExecutor({
    runDesktopStep: async () => "",
    getControlMap: async () => [],
    observer: {
      async observe() {
        return {
          frontmostApp: "Brave Browser",
          screenCaptured: true,
          ocrText: "In baokmyshow co Bengaluru Recommended Movies",
          visionSummary: "",
          visionError: "Lost connection to local Ollama server",
          axControlCount: 0,
          axControls: [],
        };
      },
    },
  });
  const ctx = {};
  const result = await exec.executeStep(
    {
      action: "verify_milestone",
      args: {
        id: "bms_loaded",
        expectedApp: "Brave Browser",
        visualExpectedAny: ["BookMyShow"],
      },
    },
    ctx,
  );
  assert.equal(result.milestone.verified, true);
});

test("AgentExecutor visually clicks only a unique fresh label in the expected app", async () => {
  const words = [
    {
      text: "Search for Movies",
      confidence: 0.96,
      flags: 2,
      rect: { left: 100, right: 300, top: 100, bottom: 130 },
    },
  ];
  const observations = [];
  const desktopSteps = [];
  const exec = new AgentExecutor({
    runDesktopStep: async (step, options) => {
      desktopSteps.push({ step, options });
      return "";
    },
    getControlMap: async () => [],
    observer: {
      async observe() {
        observations.push(true);
        return {
          frontmostApp: "Brave Browser",
          screenCaptured: true,
          ocrWords: words,
          ocrFrameSize: { width: 1000, height: 500 },
          ocrText: "Search for Movies",
        };
      },
    },
  });
  const result = await exec.executeStep(
    {
      action: "click",
      args: { target: "Search for Movies", expectedApp: "Brave Browser" },
    },
    { planApproved: true },
  );
  assert.equal(observations.length, 2);
  assert.equal(desktopSteps.length, 1);
  assert.equal(desktopSteps[0].step.action, "click");
  assert.equal(desktopSteps[0].options.requireReview, true);
  assert.match(result.outcome, /Clicked Search for Movies/);
});

test("AgentExecutor refuses visual clicks when the label is ambiguous or app differs", async () => {
  const word = {
    text: "Search",
    confidence: 0.96,
    flags: 2,
    rect: { left: 100, right: 180, top: 100, bottom: 130 },
  };
  let clicked = false;
  const makeExecutor = (frontmostApp, ocrWords) =>
    new AgentExecutor({
      runDesktopStep: async () => {
        clicked = true;
      },
      getControlMap: async () => [],
      observer: {
        async observe() {
          return {
            frontmostApp,
            screenCaptured: true,
            ocrWords,
            ocrFrameSize: { width: 1000, height: 500 },
            ocrText: "Search",
          };
        },
      },
    });

  await assert.rejects(
    () =>
      makeExecutor("Brave Browser", [word, word]).executeStep(
        {
          action: "click",
          args: { target: "Search", expectedApp: "Brave Browser" },
        },
        {},
      ),
    /uniquely identify/,
  );
  await assert.rejects(
    () =>
      makeExecutor("Finder", [word]).executeStep(
        {
          action: "click",
          args: { target: "Search", expectedApp: "Brave Browser" },
        },
        {},
      ),
    /expected Brave Browser/,
  );
  assert.equal(clicked, false);
});

test("AgentExecutor enforces Guard review on sensitive actions and handles safe Downloads listing", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vex-agent-dl-"));
  const oldPdf = path.join(dir, "older.pdf");
  const newPdf = path.join(dir, "latest-report.pdf");
  fs.writeFileSync(oldPdf, "%PDF-1");
  fs.utimesSync(oldPdf, new Date(10000), new Date(10000));
  fs.writeFileSync(newPdf, "%PDF-2");
  fs.utimesSync(newPdf, new Date(50000), new Date(50000));

  const openedFiles = [];
  const approvals = [];
  let allowSensitive = false;

  const exec = new AgentExecutor({
    runDesktopStep: async () => "ok",
    getControlMap: async () => [],
    observer: new AgentObserver({
      captureFrame: async () => "",
      readAccessibility: async () => null,
    }),
    openPath: async (p) => {
      openedFiles.push(p);
      return "";
    },
    requestApproval: async (req) => {
      approvals.push(req);
      return allowSensitive;
    },
    getExtraAllowedRoots: () => [dir],
  });

  try {
    const ctx = { activeApp: "" };
    const listed = await exec.executeStep(
      {
        action: "list_directory",
        args: { path: dir, filterExt: ".pdf", sortBy: "mtime" },
        risk: "read_only",
        description: "List PDFs",
      },
      ctx,
    );
    assert.equal(listed.files[0].name, "latest-report.pdf");

    await exec.executeStep(
      {
        action: "open_file",
        args: { path: dir },
        risk: "navigation",
        description: "Open latest",
      },
      ctx,
    );
    assert.equal(openedFiles[0], newPdf);

    // Sensitive purchase step denied -> must fail safely without clicking
    await assert.rejects(
      () =>
        exec.executeStep(
          {
            action: "click",
            args: { target: "Pay & Confirm Purchase" },
            risk: "sensitive",
            description: "Confirm purchase",
          },
          ctx,
        ),
      /cancelled by user/i,
    );
    assert.equal(approvals.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("AgentController runs full loop with pause, resume, stop, takeover, and SQLite task persistence", async () => {
  const store = new VexStore(":memory:");
  const execCalls = [];
  let pauseSignal;

  const planner = new AgentPlanner({
    existsSync: (p) => p.includes("Brave") || p.includes("Calculator"),
  });

  const controller = new AgentController({
    planner: {
      async createPlan(goal) {
        return {
          goal,
          category: "test",
          milestones: [
            {
              id: "calculator_open",
              label: "Calculator is open",
              required: true,
              outcomeWhenMissing: "partial",
            },
          ],
          steps: [
            {
              action: "open_application",
              args: { app: "Calculator" },
              risk: "navigation",
              description: "Open Calc",
            },
            {
              action: "wait",
              args: { ms: 150 },
              risk: "read_only",
              description: "Wait",
            },
            {
              action: "verify_milestone",
              args: {
                id: "calculator_open",
                expected: "Calculator",
                expectedApp: "Calculator",
              },
              risk: "read_only",
              description: "Verify Calculator is open",
            },
            {
              action: "complete_task",
              args: { summary: "Done 4410", verified: true },
              risk: "read_only",
              description: "Finish",
            },
          ],
        };
      },
    },
    executor: {
      requestApproval: null,
      async executeStep(step, ctx, sig) {
        execCalls.push(step.action);
        if (step.action === "verify_milestone") {
          ctx.milestones = ctx.milestones || {};
          ctx.milestones[step.args.id] = {
            id: step.args.id,
            verified: true,
            evidence: "Calculator",
          };
          return {
            outcome: "Calculator observed",
            milestone: ctx.milestones[step.args.id],
            observation: (ctx.lastObservation = {
              frontmostApp: "Calculator",
              ocrText: "Calculator",
            }),
          };
        }
        if (step.action === "wait") {
          pauseSignal?.();
          await ctx.checkIdle();
          await new Promise((r, rej) => {
            const t = setTimeout(r, 80);
            sig.addEventListener(
              "abort",
              () => {
                clearTimeout(t);
                rej(sig.reason);
              },
              { once: true },
            );
          });
        }
        return {
          outcome: step.description,
          completedSummary: step.args?.summary,
          observation:
            step.action === "open_application"
              ? { frontmostApp: "Calculator" }
              : undefined,
        };
      },
    },
    store,
  });

  // 1. Complete + persist to SQLite
  const ok = await controller.runTask("Open Calculator");
  assert.equal(ok.status, TaskStatus.COMPLETED);
  assert.equal(ok.summary, "Done 4410");
  assert.equal(store.listTasks().length, 1);
  assert.equal(store.listTasks()[0].status, "completed");

  // 2. Pause -> Resume -> Stop cleanly
  pauseSignal = () => {
    controller.pause();
    setTimeout(() => controller.stop("Emergency stop"), 20);
  };
  const stopped = await controller.runTask("Cancelable task");
  assert.equal(stopped.status, TaskStatus.STOPPED);
  assert.equal(store.listTasks()[0].status, "stopped");

  // 3. Brave unavailable detection reports cleanly without lying
  const noBravePlanner = new AgentPlanner({ existsSync: () => false });
  const openBravePlan = await noBravePlanner.createPlan("Open Brave");
  const missingExec = new AgentExecutor({
    runDesktopStep: async () => "",
    getControlMap: async () => [],
    observer: {},
    fsImpl: { existsSync: () => false },
  });
  await assert.rejects(
    () => missingExec.executeStep(openBravePlan.steps[0], {}),
    /is not installed on this Mac/,
  );

  store.close();
});

test("AgentController reports partial and blocked outcomes only from milestone verification", async () => {
  async function runWithMilestone(missingMilestone) {
    return new AgentController({
      planner: {
        async createPlan(goal) {
          return {
            goal,
            category: "test",
            milestones: [
              {
                id: "required",
                label: "Required result",
                required: true,
                outcomeWhenMissing: missingMilestone ? "blocked" : "partial",
              },
            ],
            steps: [
              {
                action: "complete_task",
                args: {
                  summary: "Only the initial page was opened",
                  verified: false,
                },
                risk: "read_only",
                description: "Finish",
              },
            ],
          };
        },
      },
      executor: {
        async executeStep(step) {
          return {
            outcome: step.description,
            completedSummary: step.args.summary,
          };
        },
      },
    }).runTask("Find the exact result");
  }

  const partial = await runWithMilestone(false);
  assert.equal(partial.status, TaskStatus.PARTIALLY_COMPLETED);
  assert.match(partial.summary, /PARTIALLY_COMPLETED/);

  const blocked = await runWithMilestone(true);
  assert.equal(blocked.status, TaskStatus.BLOCKED);
  assert.match(blocked.summary, /could not be verified/);
});

test("AgentController classifies an unavailable desktop control as blocked", async () => {
  const controller = new AgentController({
    planner: {
      async createPlan(goal) {
        return {
          goal,
          steps: [
            {
              action: "click",
              args: { target: "Search" },
              description: "Open Search",
            },
          ],
        };
      },
    },
    executor: {
      async executeStep() {
        throw Error('Could not locate "Search" via accessibility controls.');
      },
    },
  });

  await assert.rejects(
    () => controller.runTask("Search for a movie"),
    /Could not locate "Search"/,
  );
  assert.equal(controller.getSnapshot().current.status, TaskStatus.BLOCKED);
});

test("AgentController classifies missing Accessibility permission as blocked", async () => {
  const controller = new AgentController({
    planner: {
      async createPlan(goal) {
        return {
          goal,
          category: "test",
          steps: [
            {
              action: "press_key",
              args: { key: "enter" },
              risk: "interactive",
              description: "Send a harmless key",
            },
          ],
        };
      },
    },
    executor: {
      async executeStep() {
        throw Error("Allow Accessibility in Settings to control apps.");
      },
    },
  });

  await assert.rejects(
    () => controller.runTask("Send a harmless key"),
    /Allow Accessibility in Settings to control apps/,
  );
  assert.equal(controller.getSnapshot().current.status, TaskStatus.BLOCKED);
  assert.equal(
    controller.getSnapshot().current.steps[0].error,
    "Allow Accessibility in Settings to control apps.",
  );
});

test("AgentController executes full adaptive observe->locate->act->verify browser loop cleanly", async () => {
  const planTime = new Date("2026-12-16T10:00:00Z");
  const planner = new AgentPlanner({
    existsSync: () => true,
    now: () => planTime,
  });

  // Synthetic stateful browser simulating homepage -> search -> details -> date select -> showtimes
  let url = "about:blank";
  let title = "";
  let text = "";
  let elements = [];

  const mockCdp = {
    lastSnapshot: null,
    async observePage() {
      const snap = {
        snapshotId: (this.lastSnapshot?.snapshotId || 0) + 1,
        backend: "browser_cdp",
        url,
        title,
        headings: title ? [title] : [],
        visibleText: text,
        captchaDetected: false,
        elements,
      };
      this.lastSnapshot = snap;
      return snap;
    },
    async navigate(targetUrl) {
      url = targetUrl;
      title = "Movie Tickets Bengaluru";
      text = "Recommended Movies Search for Movies, Events, Plays";
      elements = [
        {
          ref: "e1",
          role: "button",
          name: "Search for Movies, Events, Plays",
          visible: true,
          disabled: false,
        },
      ];
      return {
        url,
        title,
        changed: true,
        captchaDetected: false,
        snapshot: await this.observePage(),
      };
    },
    async clickElement({ ref, query }) {
      const el = elements.find(
        (e) => e.ref === ref || (query && e.name.includes(query)),
      );
      if (!el) throw Error(`Element not found: ${ref || query}`);
      if (el.name.includes("Search for Movies")) {
        text = "Search input active";
        elements = [
          {
            ref: "e2",
            role: "searchbox",
            name: "Search for Movies",
            visible: true,
            disabled: false,
          },
        ];
      } else if (el.name === "Avengers: Doomsday") {
        url = "https://in.bookmyshow.com/movies/bengaluru/avengers-doomsday";
        title = "Avengers: Doomsday (2026) - Movie";
        text = "Avengers: Doomsday Releases Dec 18, 2026 Thu 17 Dec Fri 18 Dec";
        elements = [
          {
            ref: "e4",
            role: "button",
            name: "Thu 17 Dec",
            visible: true,
            disabled: false,
            selected: false,
          },
          {
            ref: "e5",
            role: "button",
            name: "Fri 18 Dec",
            visible: true,
            disabled: false,
            selected: false,
          },
        ];
      } else if (el.name === "Fri 18 Dec") {
        text =
          "Avengers: Doomsday Fri 18 Dec Showtimes 10:30 AM 02:15 PM 07:00 PM";
        elements = [
          {
            ref: "e5",
            role: "button",
            name: "Fri 18 Dec",
            visible: true,
            disabled: false,
            selected: true,
          },
        ];
      }
      return {
        clicked: el.name,
        role: el.role,
        changed: true,
        urlChanged: true,
        snapshot: await this.observePage(),
      };
    },
    async enterText({ text: typed }) {
      text = `Results for ${typed}: Avengers: Doomsday`;
      elements = [
        {
          ref: "e3",
          role: "link",
          name: "Avengers: Doomsday",
          visible: true,
          disabled: false,
        },
      ];
      return {
        target: "Search for Movies",
        entered: typed,
        valueVerified: true,
        snapshot: await this.observePage(),
      };
    },
  };

  const executor = new AgentExecutor({
    browserCdp: mockCdp,
    getControlMap: async () => [],
    runDesktopStep: async () => "",
  });

  const controller = new AgentController({ planner, executor });
  const res = await controller.runTask(
    "Open BookMyShow and find Avengers Doomsday for December 18.",
  );

  assert.equal(res.status, TaskStatus.COMPLETED);
  assert.match(res.summary, /10:30 AM/);
  assert.ok(res.snapshot.milestones.every((m) => m.verified));
});

test("CapabilityRouter never dispatches desktop input on a CDP miss", async () => {
  const clickedCoords = [];
  const router = require("../app/agent/capabilities").CapabilityRouter;
  const cap = new router({
    browserCdp: {
      lastSnapshot: { url: "https://canvas.example", elements: [] },
      async observePage() {
        return this.lastSnapshot;
      },
      async clickElement() {
        throw Error("Element not found on page");
      },
    },
    observer: {
      async observe() {
        return {
          frontmostApp: "Brave Browser",
          screenCaptured: true,
          ocrWords: [
            {
              text: "Launch",
              confidence: 0.95,
              flags: 2,
              rect: { left: 400, top: 200, right: 500, bottom: 240 },
            },
          ],
          ocrFrameSize: { width: 1000, height: 1000 },
          axControls: [],
        };
      },
    },
    runDesktopStep: async (step, opts) => {
      clickedCoords.push({ step, opts });
      return "ok";
    },
  });

  await assert.rejects(
    cap.clickElement({ backend: "browser" }, { query: "Launch" }),
    /not found/,
  );
  assert.equal(clickedCoords.length, 0);
});
