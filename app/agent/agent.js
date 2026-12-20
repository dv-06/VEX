const { assertReadOnlyWorkflow, verifyWorkflowStep } = require("../workflows");
const { isSkillCommand, prepareSkill, skillStep } = require("./skills");
const { isDeepStrictEqual } = require("node:util");
const { classifyRisk, ALLOWED_ACTIONS } = require("./action-schema");
const {
  AttemptJournal,
  EvidenceVerifier,
  MUTATIONS,
  createAttempt,
  transition,
} = require("./action-lifecycle");
const { Outcome, OutcomeMonitor } = require("./outcome-monitor");
const { validateFixtureRequest } = require("./native-fixture-contract");
const {
  MAX_CAPTURE_AGE_US,
  preflightNativeFixture,
} = require("../controls/native-fixture-preflight");

const fixtureRequestOption = Symbol("native fixture request");


function untilAborted(promise, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    Promise.resolve(promise)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}
const { EventEmitter } = require("node:events");
const { TaskStateManager, TaskStatus } = require("./task-state");

const MAX_EXECUTION_MS = 120000;
const PER_ACTION_TIMEOUT_MS = 35000;
const MAX_ADAPTIVE_STEPS = 14;

class AgentController extends EventEmitter {
  constructor({
    planner,
    executor,
    store = null,
    verifier = new EvidenceVerifier(),
    decisionCoordinator = null,
    outcomeMonitor = new OutcomeMonitor(),
    approvalTimeoutMs = 24000,
    memoryBudget = null,
    maxExecutionMs = MAX_EXECUTION_MS,
    perActionTimeoutMs = PER_ACTION_TIMEOUT_MS,
    nativeFixture = null,
    checkAdmission = () => {},
    onWatchEscape = () => {},
    onClearEscape = () => {},
  }) {
    super();
    this.planner = planner;
    this.executor = executor;
    this.verifier = verifier;
    this.decisionCoordinator = decisionCoordinator;
    this.outcomeMonitor = outcomeMonitor;
    this.approvalTimeoutMs = approvalTimeoutMs;
    this.contextEpoch = 0;
    this.journal = new AttemptJournal(store);
    this.memoryBudget = memoryBudget;
    this.maxExecutionMs = maxExecutionMs;
    this.perActionTimeoutMs = perActionTimeoutMs;
    this.#nativeFixture = nativeFixture;
    this.checkAdmission = checkAdmission;
    this.onWatchEscape = onWatchEscape;
    this.onClearEscape = onClearEscape;

    this.state = new TaskStateManager({ store });
    this.state.on("update", (snap) => this.emit("update", snap));

    this.activeController = null;
    this.paused = false;
    this.pauseResolvers = [];
    this.approvalResolver = null;
  }

  #nativeFixture;
  #fixturePending;
  #fixtureStorageUncertain = false;

  async runNativeFixture(request) {
    if (!this.#nativeFixture)
      throw Error("Blocked: native fixture unavailable");
    return this.runTask("Record test marker", {
      [fixtureRequestOption]: validateFixtureRequest(request),
    });
  }

  #fixtureCall(operation, signal) {
    signal.throwIfAborted();
    const pending = Promise.resolve(operation(signal)).finally(() => {
      if (this.#fixturePending === pending) this.#fixturePending = undefined;
    });
    this.#fixturePending = pending;
    return untilAborted(pending, signal);
  }

  async #runNativeFixture(request, task, context, signal) {
    const adapter = this.#nativeFixture;
    const epoch = this.contextEpoch;
    const approvalUs = Math.min(this.approvalTimeoutMs, 10_000) * 1000;
    let bound;
    const now = () => {
      const value = adapter.nowUs();
      if (!Number.isSafeInteger(value) || value < 0)
        throw Error("Blocked: fixture monotonic clock unavailable");
      return value;
    };
    const check = () => {
      signal.throwIfAborted();
      if (this.paused || epoch !== this.contextEpoch || adapter.checkScope(bound) !== true)
        throw Error("Blocked: native fixture scope changed");
    };
    const read = async () => {
      check();
      const { observation, scope } = await this.#fixtureCall(
        (activeSignal) => adapter.observe(activeSignal),
        signal,
      ) || {};
      check();
      const result = preflightNativeFixture(request, observation, { ...scope, nowUs: now() });
      if (!result.ok) throw Error("Blocked: native fixture " + result.reason);
      return result;
    };
    if (this.journal.read().some((record) =>
      record.nativeFixture?.requestId === request.requestId
    ))
      throw Error("Blocked: duplicate fixture request");
    const before = (bound = await read());
    const { prepared, displayId } = before;
    const step = {
      action: prepared.action,
      args: prepared.args,
      description: "Record test marker",
      risk: "sensitive",
    };
    const observationId = prepared.baseline.observationId;
    const record = createAttempt(
      task.id, 0, step.action, { snapshotId: observationId },
      "native", prepared.identity.platform, "sensitive",
    );
    Object.assign(context, {
      attemptId: record.attemptId,
      nativeFocus: before,
    });
    this.state.setPlan([step], []);
    this.state.beginStep(0);
    check();
    const expiresUs = now() + approvalUs;
    const approved = await this.#approval(0, step, context, signal, {
      reason: "Activate Record test marker once",
      details: `In the VEX Native Test Fixture (session ${prepared.identity.sessionId}, ${prepared.identity.platform}). Change Ready to Recorded once.`,
      timeoutMs: approvalUs / 1000,
    });
    check();
    if (!approved) throw Error("Blocked: fixture approval denied or expired");
    const fresh = await read();
    const baseline = fresh.prepared.baseline;
    if (
      !isDeepStrictEqual(prepared.identity, fresh.prepared.identity) ||
      displayId !== fresh.displayId ||
      baseline.observationId === observationId ||
      baseline.adapterGeneration !== prepared.baseline.adapterGeneration ||
      baseline.captureSequence <= prepared.baseline.captureSequence ||
      baseline.captureStartUs < prepared.baseline.captureEndUs ||
      baseline.marker !== prepared.baseline.marker ||
      now() >= expiresUs
    )
      throw Error("Blocked: fixture approval scope expired or changed");
    check();

    let attempt = transition(transition(record, "policy_checked"), "verified");
    attempt = transition(attempt, "dispatch_intent", {
      approvalState: "approved",
      dispatchState: "possibly_dispatched",
      dispatchIntentAt: Date.now(),
      nativeFixture: {
        version: prepared.version,
        requestId: request.requestId,
        approvalId: record.actionId,
        epoch,
        approved: before,
        revalidated: fresh,
      },
    });
    // A write failure can be ambiguous, including a successful commit followed
    // by failure restoring the database connection settings.
    const persist = (next, options) => {
      try {
        this.journal.saveFixture(next, options);
      } catch (error) {
        this.#fixtureStorageUncertain = true;
        throw error;
      }
    };
    persist(attempt, { admission: true });
    let enteredDelivery = false;
    try {
      bound = fresh;
      check();
      const dispatchUs = now();
      if (
        dispatchUs >= expiresUs ||
        dispatchUs < baseline.captureEndUs ||
        dispatchUs - baseline.captureStartUs > MAX_CAPTURE_AGE_US
      )
        throw Error("Blocked: fixture approval or observation expired before delivery");
      await this.#fixtureCall(
        (activeSignal) => {
          enteredDelivery = true;
          return adapter.activateOnce(fresh.prepared, activeSignal);
        },
        signal,
      );
      const settledUs = now();
      check();
      attempt = transition(attempt, "observing");
      const evidence = await this.#fixtureCall(
        (activeSignal) => adapter.readback(activeSignal),
        signal,
      );
      check();
      const outcome = this.outcomeMonitor.classifyNativeFixture(fresh, {
        observation: evidence?.observation,
        scope: { ...evidence?.scope, nowUs: now() },
      }, settledUs);
      const verified = outcome === Outcome.SUCCESS;
      const final = transition(attempt, verified ? "settled" : "uncertain", {
        verificationState: outcome,
        reason: verified ? "" : "native_readback_unconfirmed",
      });
      persist(final);
      attempt = final;
      const status = verified ? TaskStatus.COMPLETED : TaskStatus.PARTIALLY_COMPLETED;
      const summary = verified ? "Test marker recorded and verified." : "Test marker requires review.";
      if (verified) this.state.completeStep(0, { outcome: summary, approvalState: "approved" });
      else this.state.failStep(0, summary);
      this.state.setStatus(status, { summary });
      return { taskId: task.id, status, summary, snapshot: this.state.snapshot().current };
    } catch (error) {
      if (
        !this.#fixtureStorageUncertain &&
        ["dispatch_intent", "observing"].includes(attempt.phase)
      )
        persist(enteredDelivery
          ? transition(attempt, "uncertain", { reason: "native_fixture_interrupted" })
          : transition(attempt, "closed", {
              reason: "native_fixture_blocked_before_delivery",
              dispatchState: "not_dispatched",
              verificationState: Outcome.FAILURE,
            }));
      throw error;
    }
  }

  isRunning() {
    return Boolean(this.activeController);
  }

  getSnapshot() {
    return this.state.snapshot();
  }

  pause() {
    if (!this.activeController || this.paused) return false;
    this.paused = true;
    this.contextEpoch++;
    this.approvalResolver?.(false);
    this.state.setStatus(TaskStatus.PAUSED);
    return true;
  }

  resume() {
    if (!this.activeController || !this.paused) return false;
    this.paused = false;
    this.state.setStatus(TaskStatus.EXECUTING);
    while (this.pauseResolvers.length) {
      this.pauseResolvers.shift()();
    }
    return true;
  }

  #approval(index, step, context, signal, { reason, details, timeoutMs = this.approvalTimeoutMs }) {
    signal.throwIfAborted();
    const token = require("node:crypto").randomUUID();
    const binding = () =>
      JSON.stringify([
        context.taskId,
        context.attemptId,
        this.contextEpoch,
        process.platform,
        index,
        step,
        context.backend,
        context.activeApp,
        context.nativeFocus,
        context.lastBrowserSnapshot?.activeTargetId,
        context.lastBrowserSnapshot?.snapshotId,
        context.lastBrowserSnapshot?.frameId,
        context.lastBrowserSnapshot?.loaderId,
        context.lastBrowserSnapshot?.url,
      ]);
    const scope = binding();
    const expiresAt = Date.now() + timeoutMs;
    const expiry = AbortSignal.any([
      signal,
      AbortSignal.timeout(timeoutMs),
    ]);
    return new Promise((resolve) => {
      const cancel = () => finish(false);
      const finish = (allowed) => {
        if (this.approvalResolver !== finish) return;
        this.approvalResolver = null;
        expiry.removeEventListener("abort", cancel);
        const valid =
          !expiry.aborted && Date.now() < expiresAt && binding() === scope;
        resolve(allowed && valid);
        return valid;
      };
      finish.token = token;
      this.approvalResolver = finish;
      expiry.addEventListener("abort", cancel, { once: true });
      this.state.requestApproval(index, reason, details, token);
    });
  }

  resolveApproval(approved, token) {
    if (!token || token !== this.approvalResolver?.token || this.paused)
      return false;
    return this.approvalResolver(approved === true);
  }

  stop(reason = "Stopped by user") {
    const hadRun = Boolean(this.activeController);
    this.paused = false;
    while (this.pauseResolvers.length) {
      this.pauseResolvers.shift()();
    }
    this.approvalResolver?.(false);
    this.activeController?.abort(Error(reason));
    if (hadRun) {
      this.state.setStatus(TaskStatus.STOPPED, { summary: reason, error: "" });
    }
    return hadRun;
  }

  async #waitIfPaused(signal) {
    while (this.paused) {
      signal.throwIfAborted();
      let resume;
      try {
        await untilAborted(
          new Promise((resolve) => {
            resume = resolve;
            this.pauseResolvers.push(resolve);
          }),
          signal,
        );
      } finally {
        this.pauseResolvers = this.pauseResolvers.filter((fn) => fn !== resume);
      }
    }
    signal.throwIfAborted();
  }

  async #recover(context, signal) {
    const pending = this.journal.unresolved();
    if (!pending.length) return;
    const record = pending[0];
    if (!pending.some((item) => item.nativeFixture)) {
      await untilAborted(
        this.executor.observe?.(
          { ...context, backend: record.backend },
          { signal },
        ),
        signal,
      ).catch(() => null);
    }
    signal.throwIfAborted();
    const approved = await this.#approval(
      -1,
      {
        action: "review_interrupted_attempt",
        args: { attempts: pending.map((entry) => entry.attemptId) },
      },
      context,
      signal,
      {
        reason: "Review an unresolved action",
        details:
          "Inspect the affected application and resolve any duplicate risk manually. Approve only after checking the effects. This task will stop and no input will be sent.",
      },
    );
    signal.throwIfAborted();
    if (approved) {
      for (const item of pending) {
        const unresolved =
          item.phase === "uncertain"
            ? item
            : transition(item, "uncertain", { reason: "interrupted_dispatch" });
        const reviewed = transition(unresolved, "reviewed", { reason: "user_reviewed" });
        if (item.nativeFixture) this.journal.saveFixture(reviewed);
        else this.journal.save(reviewed);
      }
    }
    throw Error(
      approved
        ? "Blocked: interrupted attempts reviewed. No action was replayed."
        : "Blocked: an interrupted action still needs manual outcome review.",
    );
  }

  async #executeProposal(index, proposed, context, signal, plan, contractPlan) {
    const step = structuredClone(proposed);
    const epoch = this.contextEpoch;
    const before = context.lastBrowserSnapshot;
    const observation = context.lastObservation;
    const elements =
      (before || observation)?.elements ||
      (before || observation)?.axControls ||
      [];
    const requestedName = step.args?.query || step.args?.target;
    const matches = step.args?.ref
      ? elements.filter((el) => el.ref === step.args.ref)
      : context.decisions &&
          requestedName &&
          ["click", "click_optional", "click_element", "enter_text"].includes(
            step.action,
          )
        ? elements.filter(
            (el) =>
              String(el.name || "")
                .trim()
                .toLowerCase() === requestedName.trim().toLowerCase(),
          )
        : [];
    const target = matches.length === 1 ? matches[0] : null;
    if (
      context.decisions &&
      before &&
      target?.ref &&
      ["click_element", "enter_text"].includes(step.action)
    )
      step.args.ref = target.ref;
    const targetName =
      target?.name || step.args?.target || step.args?.query || "";
    const consequentialClick =
      ["click", "click_optional", "click_element"].includes(step.action) &&
      /\b(?:send|publish|post|submit|confirm|reserve|book now|save|replace|move)\b/i.test(
        targetName,
      );
    const risk =
      step.risk === "sensitive" || consequentialClick
        ? "sensitive"
        : classifyRisk({
            ...step,
            description: [step.description, targetName]
              .filter(Boolean)
              .join(" "),
          });
    step.risk = risk;
    const original = structuredClone(step);
    const calculatorDigit =
      plan.category === "calculator" &&
      context.activeApp === "Calculator" &&
      step.action === "click" &&
      /^\d$/.test(step.args?.target);
    let record = createAttempt(
      context.taskId,
      index,
      step.action,
      before || observation,
      context.backend,
      process.platform,
      risk,
    );
    record = {
      ...record,
      ...(context.decisions
        ? { plannerModel: context.decisions.plannerModel }
        : {}),
      targetIdentity: {
        ref: target?.ref || null,
        tab: before?.activeTargetId ?? null,
        frame: before?.frameId ?? null,
        document: before?.loaderId ?? null,
      },
      intendedOutcome: {
        milestoneIds: (plan.milestones || []).map((m) => m.id),
      },
    };
    const move = (phase, extra, persist = false) => {
      const next = transition(record, phase, extra);
      if (persist) this.journal.save(next);
      record = next;
      this.state.setAttempt(index, record);
    };
    const mutation = MUTATIONS.has(step.action);
    const signature = JSON.stringify([
      step.action,
      context.backend,
      before?.url || context.activeApp,
      target?.name || step.args?.ref,
      target?.role,
      Object.entries(step.args || {})
        .filter(([key]) => key !== "ref")
        .sort(),
    ]);
    const previousApproval = this.executor.requestApproval;
    context.attemptId = record.attemptId;
    try {
      this.state.setAttempt(index, record);
      if (
        !ALLOWED_ACTIONS.includes(step.action) ||
        matches.length > 1 ||
        observation?.captchaDetected ||
        (context.decisions &&
          before &&
          ["click_element", "enter_text", "select_option"].includes(
            step.action,
          ) &&
          !target)
      )
        throw Error("Blocked: action policy rejected the proposal");
      if (
        mutation &&
        step.action !== "scroll" &&
        !calculatorDigit &&
        context.dispatched.has(signature)
      )
        throw Error("Blocked: this action already has a dispatch attempt");
      if (mutation && context.unverifiedSubmission)
        throw Error(
          "Blocked: verify the previous submission before sending more input",
        );
      const evidence = structuredClone({
        objective: context.objective,
        step,
        target,
        observation: before || observation,
        backend: context.backend,
        safety: risk,
        history: this.state.current.steps.slice(0, index),
        expectedOutcome: {
          milestones: plan.milestones || [],
          description: step.description,
        },
      });
      if (context.decisions) {
        const inputActions = [
          "click",
          "click_optional",
          "click_element",
          "enter_text",
          "type_text",
          "press_key",
          "scroll",
        ];
        if (
          context.backend === "native" &&
          inputActions.includes(step.action) &&
          this.executor.readNativeFocus
        ) {
          context.verifiedNativeFocus = await untilAborted(
            this.executor.readNativeFocus(signal),
            signal,
          );
          if (!context.verifiedNativeFocus)
            throw Error("Blocked: no current native focus for verification");
          evidence.nativeScope = structuredClone(context.verifiedNativeFocus);
        }
        const ai = await untilAborted(
          context.decisions.verify({ ...evidence, contractPlan }, signal),
          signal,
        );
        const aiVerdict = ["APPROVE", "REJECT", "UNCERTAIN"].includes(
          ai?.decision,
        )
          ? ai.decision
          : "UNCERTAIN";
        record = {
          ...record,
          aiDecision: aiVerdict,
          ...(ai?.modelDecision
            ? { verifierModelDecision: ai.modelDecision }
            : {}),
          verifierModel: ai?.model,
          verifierLatencyMs: ai?.latencyMs,
          verifierReleaseMs: ai?.releaseMs,
        };
        if (aiVerdict !== "APPROVE") {
          move("closed", { reason: ai?.reason || "ai_verifier_denied" }, true);
          const error = Error(
            "Blocked: AI verifier " +
              aiVerdict.toLowerCase() +
              ({
                release_unconfirmed: " because model release was unconfirmed.",
                memory_budget: " because the memory budget blocked inference.",
                timeout: " because inference timed out.",
              }[ai?.reason] || "."),
          );
          if (aiVerdict === "REJECT")
            error.code = "AI_REJECTED_BEFORE_DISPATCH";
          throw error;
        }
      }
      move("policy_checked");
      signal.throwIfAborted();
      const review = await untilAborted(
        this.verifier.verify(evidence, signal),
        signal,
      );
      const verdict = ["APPROVE", "REJECT", "UNCERTAIN"].includes(
        review?.decision,
      )
        ? review.decision
        : "UNCERTAIN";
      if (verdict !== "APPROVE") {
        move(
          "closed",
          { verifierDecision: verdict, reason: "verifier_denied" },
          true,
        );
        throw Error("Blocked: verifier " + verdict.toLowerCase());
      }
      move("verified", { verifierDecision: verdict });
      this.executor.requestApproval = async (req) => {
        const allowed = await this.#approval(index, step, context, signal, req);
        if (record.phase === "verified") {
          record = {
            ...record,
            approvalState: allowed ? "approved" : "denied",
          };
          this.state.setAttempt(index, record);
        }
        return allowed;
      };

      const beforeDispatch = async () => {
        await this.#waitIfPaused(signal);
        if (
          epoch !== this.contextEpoch ||
          !isDeepStrictEqual(original, step) ||
          context.lastBrowserSnapshot !== before ||
          context.lastObservation !== observation
        )
          throw Error("Blocked: proposal context changed");
        if (risk === "sensitive" && record.approvalState !== "approved")
          throw Error("Blocked: user approval required");
        if (
          before &&
          this.executor.browserCdp?.lastSnapshot !== undefined &&
          this.executor.browserCdp.lastSnapshot !== before
        )
          throw Error("Blocked: browser observation changed before dispatch");
        signal.throwIfAborted();
        move(
          "dispatch_intent",
          { dispatchState: mutation ? "possibly_dispatched" : "read_only" },
          mutation,
        );
        if (mutation) context.dispatched.add(signature);
        signal.throwIfAborted();
        if (epoch !== this.contextEpoch)
          throw Error("Blocked: action was interrupted before input");
      };
      let result;
      if (this.executor.executeControlledStep)
        result = await this.executor.executeControlledStep(
          step,
          context,
          signal,
          beforeDispatch,
        );
      else {
        await beforeDispatch();
        result = await this.executor.executeStep(step, context, signal);
      }
      signal.throwIfAborted();
      move("observing");
      const navigationApp = ["open_application", "focus_application"].includes(
        step.action,
      );
      if (navigationApp && !result?.observation && this.executor.observe) {
        const fresh = await untilAborted(
          this.executor.observe(context, { signal }),
          signal,
        );
        result = { ...result, observation: fresh };
      }
      if (context.skill?.capability === "browser")
        await this.executor.observe(context, { signal });
      const after = context.lastBrowserSnapshot || result?.observation;
      const milestones =
        plan.mode === "adaptive" && result?.observation
          ? this.outcomeMonitor.evaluateMilestones(plan, result.observation, {})
          : null;
      const prior = context.milestones;
      const newlyVerified =
        milestones &&
        Object.fromEntries(
          Object.entries(milestones).filter(
            ([id, m]) => m.verified && !prior[id]?.verified,
          ),
        );
      const outcome = this.outcomeMonitor.classify({
        skill: context.skill,
        step,
        target,
        before,
        after,
        result,
        milestones: newlyVerified,
        expectedMilestone: contractPlan?.proposal.milestone,
        outcomeBasis: contractPlan?.outcome.basis,
      });
      if (
        outcome !== Outcome.SUCCESS &&
        mutation &&
        (risk === "sensitive" ||
          step.action === "press_key" ||
          step.action === "open_file" ||
          (step.action === "enter_text" && step.args?.submit))
      )
        context.unverifiedSubmission = true;
      move(
        mutation &&
          outcome === Outcome.UNCERTAIN &&
          !result?.optionalTargetMissing
          ? "uncertain"
          : "settled",
        {
          verificationState: outcome,
          ...(result?.optionalTargetMissing
            ? { dispatchState: "not_dispatched" }
            : {}),
          reason: outcome === Outcome.UNCERTAIN ? "outcome_unconfirmed" : "",
        },
        true,
      );
      if (outcome === Outcome.FAILURE)
        throw Error("Blocked: observed action outcome failed verification");
      return context.skill
        ? {
            ...result,
            skillVerified: outcome === Outcome.SUCCESS,
            skillOutput:
              context.skill.id === "list"
                ? result?.listing
                : context.skill.parameters,
          }
        : result;
    } catch (error) {
      if (["dispatch_intent", "observing"].includes(record.phase)) {
        move(
          mutation ? "uncertain" : "closed",
          {
            reason: signal.aborted
              ? "interrupted_dispatch"
              : "dispatch_outcome_unknown",
          },
          true,
        );
      } else if (
        ["proposed", "policy_checked", "verified"].includes(record.phase)
      ) {
        move(
          "closed",
          {
            reason: signal.aborted
              ? "cancelled_before_dispatch"
              : "pre_dispatch_rejected",
          },
          true,
        );
      }
      throw error;
    } finally {
      this.executor.requestApproval = previousApproval;
      delete context.attemptId;
      delete context.verifiedNativeFocus;
    }
  }

  async runTask(
    goal,
    {
      conversationId = null,
      planApproved = true,
      forceLlm = false,
      readOnlyWorkflow = null,
      [fixtureRequestOption]: fixtureRequest = null,
    } = {},
  ) {
    if (this.activeController) {
      throw Error(
        "Another desktop task is currently running. Stop or wait for it to finish.",
      );
    }

    if (this.#fixturePending || this.#fixtureStorageUncertain)
      throw Error("Blocked: native fixture drainage or storage needs review");
    if (fixtureRequest && this.journal.unresolved().length)
      throw Error("Blocked: review the unresolved attempt before running a fixture");

    if (readOnlyWorkflow) {
      assertReadOnlyWorkflow(readOnlyWorkflow.plan);
      if (this.journal.unresolved().length)
        throw Error(
          "Blocked: review the unresolved attempt before running a workflow.",
        );
    }
    this.checkAdmission();
    readOnlyWorkflow?.checkAdmission?.();
    const controller = (this.activeController = new AbortController());
    let task;
    let escapeStarted = false;
    try {
      const deadlineSignal = AbortSignal.timeout(this.maxExecutionMs);
      const runSignal = AbortSignal.any([controller.signal, deadlineSignal]);
      task = this.state.startTask({ goal, conversationId });

      const context = {
        taskId: task.id,
        objective: goal,
        dispatched: new Set(),
        activeApp: "",
        backend: "native",
        planApproved,
        lastObservation: null,
        milestones: {},
        enteredQueries: [],
        lastListedFiles: [],
        lastListedDir: "",
        checkIdle: async () => this.#waitIfPaused(runSignal),
      };

      runSignal.throwIfAborted();
      readOnlyWorkflow?.checkAdmission?.();
      escapeStarted = true;
      this.onWatchEscape();
      if (fixtureRequest) return await this.#runNativeFixture(fixtureRequest, task, context, runSignal);
      if (readOnlyWorkflow) {
        const { plan, read, matches, check } = readOnlyWorkflow;
        this.state.setPlan(plan.steps, []);
        const scope = {};
        let status = TaskStatus.COMPLETED;
        let summary = "Read-only workflow observations verified.";
        for (const [index, step] of plan.steps.entries()) {
          runSignal.throwIfAborted();
          readOnlyWorkflow.checkAdmission?.();
          this.state.beginStep(index);
          const deadline = AbortSignal.timeout(4000);
          const signal = AbortSignal.any([runSignal, deadline]);
          const checkpoint = async () => {
            signal.throwIfAborted();
            await this.#waitIfPaused(signal);
            await check();
            signal.throwIfAborted();
          };
          let outcome;
          try {
            outcome = await untilAborted(
              verifyWorkflowStep(step, {
                read,
                matches,
                check: checkpoint,
                signal,
                scope,
              }),
              signal,
            );
          } catch (error) {
            if (!deadline.aborted || runSignal.aborted) {
              this.state.failStep(index, error.message);
              throw error;
            }
          }
          runSignal.throwIfAborted();
          readOnlyWorkflow.checkAdmission?.();
          if (!outcome) {
            status = TaskStatus.PARTIALLY_COMPLETED;
            summary = "Workflow observation could not be verified.";
            this.state.failStep(index, summary);
            break;
          }
          this.state.completeStep(index, {
            outcome,
            approvalState: "not_required",
          });
        }
        runSignal.throwIfAborted();
        readOnlyWorkflow.checkAdmission?.();
        this.state.setStatus(status, { summary });
        runSignal.throwIfAborted();
        readOnlyWorkflow.checkAdmission?.();
        return {
          taskId: task.id,
          status,
          summary,
          snapshot: this.state.snapshot().current,
        };
      }
      if (this.memoryBudget && !isSkillCommand(goal)) {
        const mem = await this.memoryBudget.canInfer({ forceSample: false });
        runSignal.throwIfAborted();
        if (!mem.allowed) throw Error(mem.reason);
      }
      await this.#recover(context, runSignal);
      if (isSkillCommand(goal)) {
        const skill = prepareSkill(goal, process.platform);
        const signal = AbortSignal.any([
          runSignal,
          AbortSignal.timeout(skill.timeoutMs),
        ]);
        context.skill = skill;
        if (skill.capability === "browser") {
          if (!this.executor.capabilities?.hasBrowserBackend())
            throw Error("Blocked: managed browser capability unavailable.");
          context.backend = "browser";
          await this.executor.observe(context, { signal });
        }
        const step = {
          ...skillStep(skill, context.lastBrowserSnapshot),
          description: skill.description,
          ...(skill.capability === "browser" ? { risk: "sensitive" } : {}),
        };
        const plan = { steps: [step] };
        this.state.setPlan(plan.steps, []);
        this.state.beginStep(0);
        let result;
        try {
          result = await this.#executeProposal(0, step, context, signal, plan);
        } catch (error) {
          this.state.failStep(0, error.message);
          throw error;
        }
        const status = result.skillVerified
          ? TaskStatus.COMPLETED
          : TaskStatus.PARTIALLY_COMPLETED;
        const summary = result.skillVerified
          ? result.outcome
          : "Skill outcome unverified. Review before retrying.";
        this.state.completeStep(0, {
          outcome: summary,
          approvalState: result.approvalState || "not_required",
        });
        this.state.setStatus(status, { summary });
        this.emit("done", { task: this.state.snapshot().current, summary });
        return {
          taskId: task.id,
          status,
          summary,
          output: result.skillVerified ? result.skillOutput : undefined,
          snapshot: this.state.snapshot().current,
        };
      }
      context.decisions = this.decisionCoordinator
        ? await untilAborted(
            this.decisionCoordinator.start(runSignal),
            runSignal,
          )
        : null;
      const planner = context.decisions?.planner || this.planner;
      let observation = null;
      if (context.decisions && this.executor.observe)
        observation = await untilAborted(
          this.executor.observe(context, { signal: runSignal }),
          runSignal,
        );
      const plan = await untilAborted(
        planner.createPlan(goal, {
          forceLlm: forceLlm || !!context.decisions,
          observation,
          signal: runSignal,
        }),
        runSignal,
      );
      if (
        context.decisions &&
        plan.mode !== "adaptive" &&
        plan.steps.some((step) =>
          [
            "navigate",
            "click_element",
            "select_option",
            "enter_text",
            "verify_state",
          ].includes(step.action),
        )
      )
        context.backend = "browser";
      runSignal.throwIfAborted();
      this.state.setPlan(plan.steps || [], plan.milestones || []);

      if (plan.mode === "adaptive") {
        return await this.#runAdaptiveTask(task, plan, context, runSignal);
      }

      let finalSummary = "";
      let revisedPlan = false;
      let lastMutation = -1,
        lastProof = -1;
      for (let i = 0; i < plan.steps.length; i++) {
        await this.#waitIfPaused(runSignal);
        let step = plan.steps[i];
        let stepIndex = i;
        this.state.beginStep(stepIndex);

        const stepTimeout = AbortSignal.timeout(this.perActionTimeoutMs);
        const stepSignal = AbortSignal.any([runSignal, stepTimeout]);

        try {
          const unmet = (step.requiresMilestones || []).filter(
            (id) => !context.milestones[id]?.verified,
          );
          if (unmet.length) {
            throw Error(
              `Blocked: prerequisite milestone(s) not verified: ${unmet.join(", ")}`,
            );
          }
          if (context.decisions && this.executor.observe) {
            const fresh = await untilAborted(
              this.executor.observe(context, { signal: stepSignal }),
              stepSignal,
            );
            if (fresh) context.lastObservation = fresh;
          }
          let previousObservation = context.lastObservation;
          let result;
          try {
            result = await this.#executeProposal(
              stepIndex,
              step,
              context,
              stepSignal,
              plan,
            );
          } catch (error) {
            if (
              !context.decisions ||
              revisedPlan ||
              error.code !== "AI_REJECTED_BEFORE_DISPATCH" ||
              typeof planner.reviseStep !== "function"
            )
              throw error;
            revisedPlan = true;
            this.state.failStep(stepIndex, error.message);
            const fresh = await untilAborted(
              this.executor.observe(context, { signal: stepSignal }),
              stepSignal,
            );
            stepSignal.throwIfAborted();
            if (!fresh) throw error;
            context.lastObservation = previousObservation = fresh;
            const candidate = await untilAborted(
              planner.reviseStep({
                goal,
                rejected: step,
                observation: fresh,
                signal: stepSignal,
              }),
              stepSignal,
            );
            if (
              !candidate ||
              candidate.action !== step.action ||
              isDeepStrictEqual(candidate.args, step.args)
            )
              throw error;
            // A revised argument cannot drop safety classification or prerequisites.
            step = { ...step, args: candidate.args };
            stepIndex = this.state.appendStep(step);
            this.state.beginStep(stepIndex);
            result = await this.#executeProposal(
              stepIndex,
              step,
              context,
              stepSignal,
              plan,
            );
          }
          stepSignal.throwIfAborted();
          if (result?.activeApp) this.state.setActiveApp(result.activeApp);
          if (result?.observation)
            this.state.addObservation(result.observation);
          if (["verify_milestone", "verify_state"].includes(step.action)) {
            const fresh =
              result?.observation !== previousObservation &&
              this.outcomeMonitor.acceptMilestone(
                result,
                context.lastObservation,
              );
            if (fresh) lastProof = i;
            else {
              const milestoneId = step.args?.milestoneId || step.args?.id;
              if (context.milestones[milestoneId])
                context.milestones[milestoneId] = {
                  ...context.milestones[milestoneId],
                  verified: false,
                };
              if (result?.milestone)
                result.milestone = { ...result.milestone, verified: false };
            }
          }
          if (MUTATIONS.has(step.action)) lastMutation = i;
          if (result?.milestone) this.state.setMilestone(result.milestone);
          if (result?.completedSummary) finalSummary = result.completedSummary;
          this.state.completeStep(stepIndex, {
            outcome: result?.outcome || "",
            approvalState: result?.approvalState || "not_required",
          });
        } catch (stepErr) {
          const cleanErr = runSignal.aborted
            ? runSignal.reason?.message || "Task stopped"
            : stepErr?.message || "Step execution failed";
          this.state.failStep(stepIndex, cleanErr);
          throw Error(cleanErr);
        }
      }

      if (!finalSummary) {
        finalSummary = context.lastObservation?.visionSummary
          ? `${goal}\n\nObserved on screen: ${context.lastObservation.visionSummary}`
          : `Executed ${plan.steps.length} steps for "${goal}".`;
      }

      const plannedMilestones = Array.isArray(plan.milestones)
        ? plan.milestones
        : [];
      const missingRequired = plannedMilestones.filter(
        (milestone) =>
          milestone.required !== false &&
          !context.milestones[milestone.id]?.verified,
      );
      const missingBlocked = missingRequired.filter(
        (milestone) =>
          milestone.outcomeWhenMissing === "blocked" ||
          context.milestones[milestone.id]?.outcomeWhenMissing === "blocked",
      );

      let outcomeStatus = TaskStatus.COMPLETED;
      let outcomeSummary = finalSummary;
      if (missingBlocked.length) {
        outcomeStatus = TaskStatus.BLOCKED;
        outcomeSummary = `${missingBlocked.map((m) => m.label).join(", ")} could not be verified.`;
      } else if (missingRequired.length) {
        outcomeStatus = TaskStatus.PARTIALLY_COMPLETED;
        outcomeSummary = `PARTIALLY_COMPLETED: ${missingRequired.map((m) => m.label).join(", ")} remain unverified.`;
      } else if (!plannedMilestones.some((m) => m.required !== false)) {
        outcomeStatus = TaskStatus.PARTIALLY_COMPLETED;
        outcomeSummary = `PARTIALLY_COMPLETED: The plan defined no verifiable required outcome.`;
      }

      if (
        outcomeStatus === TaskStatus.COMPLETED &&
        (lastMutation > lastProof || context.unverifiedSubmission)
      ) {
        outcomeStatus = TaskStatus.PARTIALLY_COMPLETED;
        outcomeSummary = "No fresh verification after final action.";
      }
      this.state.setStatus(outcomeStatus, { summary: outcomeSummary });
      this.emit("done", {
        task: this.state.snapshot().current,
        summary: outcomeSummary,
      });
      return {
        taskId: task.id,
        status: outcomeStatus,
        summary: outcomeSummary,
        snapshot: this.state.snapshot().current,
      };
    } catch (error) {
      if (!task) throw error;
      const aborted = controller.signal.aborted;
      const msg = aborted
        ? controller.signal.reason?.message || "Execution stopped."
        : error?.message || "Task failed.";
      const blocked =
        /^Blocked:|Could not locate .+ via accessibility controls|Allow Accessibility in Settings to control apps|is not installed on this Mac|Automated verification\/CAPTCHA detected|outside allowed user folders|Access to credential or sensitive system paths is blocked|Action cancelled by user/i.test(
          msg,
        );
      const nextStatus = aborted
        ? TaskStatus.STOPPED
        : blocked
          ? TaskStatus.BLOCKED
          : TaskStatus.FAILED;
      this.state.setStatus(nextStatus, {
        error: aborted ? "" : msg,
        summary: msg,
      });
      this.emit("taskError", {
        task: this.state.snapshot().current,
        message: msg,
        stopped: aborted,
      });
      if (aborted) {
        return {
          taskId: task.id,
          status: TaskStatus.STOPPED,
          summary: msg,
          snapshot: this.state.snapshot().current,
        };
      }
      throw Error(msg);
    } finally {
      try {
        this.paused = false;
        if (escapeStarted) this.onClearEscape();
      } finally {
        this.activeController = null;
      }
    }
  }

  async #runAdaptiveTask(task, plan, context, runSignal) {
    context.backend =
      plan.category?.startsWith("browser") || plan.initialUrl
        ? "browser"
        : "native";
    const stepHistory = [];
    const planner = context.decisions?.planner || this.planner;
    let replanned = false;
    const seenSignatures = new Map();
    let stopReason = "";
    let forcedStatus = "";
    let obs = null;

    const evaluate = (observation) =>
      this.outcomeMonitor.evaluateMilestones(plan, observation, context);
    const syncMilestones = (evaluated) => {
      for (const m of Object.values(evaluated || {})) {
        this.state.setMilestone(m);
      }
    };

    for (let iter = 0; iter < MAX_ADAPTIVE_STEPS; iter++) {
      await this.#waitIfPaused(runSignal);
      const stepTimeout = AbortSignal.timeout(this.perActionTimeoutMs);
      const stepSignal = AbortSignal.any([runSignal, stepTimeout]);

      if (!obs) {
        this.state.setStatus(TaskStatus.OBSERVING);
        obs = await this.executor.observe(context, {
          needVision: false,
          needOcr: context.backend !== "browser",
          signal: stepSignal,
        });
        if (obs) {
          context.lastObservation = obs;
          this.state.addObservation(obs);
        }
      }

      runSignal.throwIfAborted();
      if (obs?.captchaDetected) {
        forcedStatus = TaskStatus.BLOCKED;
        stopReason = "Blocked: authentication or CAPTCHA";
        break;
      }
      const evaluated = evaluate(obs);
      syncMilestones(evaluated);
      const milestoneList = Object.values(evaluated);
      if (
        milestoneList.some((m) => m.required) &&
        milestoneList.every((m) => !m.required || m.verified)
      ) {
        forcedStatus = TaskStatus.COMPLETED;
        stopReason = `Verified all ${milestoneList.length} milestone(s) for "${plan.goal}".`;
        break;
      }

      const initialLoaded =
        Boolean(evaluated.page_loaded?.verified) &&
        (plan.category !== "browser_navigation" ||
          obs?.url === plan.initialUrl);
      const decision =
        iter === 0 && plan.initialUrl && !initialLoaded
          ? context.decisions
            ? await untilAborted(
                planner.proposeNavigation({
                  goal: task.goal,
                  url: plan.initialUrl,
                  observation: obs,
                  signal: stepSignal,
                }),
                stepSignal,
              )
            : {
                done: false,
                source: "initial_navigation",
                step: {
                  action: "navigate",
                  args: { url: plan.initialUrl },
                  description: `Navigate to ${plan.initialUrl}`,
                  risk: "navigation",
                },
              }
          : await untilAborted(
              planner.decideNextAction({
                goal: task.goal,
                plan,
                milestones: milestoneList,
                observation: obs,
                history: stepHistory,
                stepIndex: iter,
                signal: stepSignal,
              }),
              stepSignal,
            );

      await this.#waitIfPaused(stepSignal);
      if (decision.done) {
        forcedStatus = decision.status || TaskStatus.PARTIALLY_COMPLETED;
        stopReason = decision.reason || "";
        break;
      }

      const step = decision.step;
      const sig = JSON.stringify([
        step.action,
        step.args?.url || "",
        obs?.url,
        obs?.elements?.find((e) => e.ref === step.args?.ref)?.name ||
          step.args?.ref ||
          "",
        step.args?.key,
        step.args?.dy,
        step.args?.query || "",
        step.args?.text || "",
      ]);
      const repeatCount = (seenSignatures.get(sig) || 0) + 1;
      seenSignatures.set(sig, repeatCount);
      if (
        repeatCount >
        ([
          "click_element",
          "select_option",
          "enter_text",
          "press_key",
          "click",
          "type_text",
          "navigate",
        ].includes(step.action)
          ? 1
          : 2)
      ) {
        forcedStatus = milestoneList.some((m) => m.verified)
          ? TaskStatus.PARTIALLY_COMPLETED
          : TaskStatus.BLOCKED;
        stopReason = `Stopped repeated "${step.description}" without further state progress.`;
        break;
      }

      const stepIdx = this.state.appendStep(step);
      this.state.beginStep(stepIdx);

      try {
        const res = await this.#executeProposal(
          stepIdx,
          step,
          context,
          stepSignal,
          plan,
          decision.contractPlan,
        );
        stepSignal.throwIfAborted();
        if (res?.activeApp) this.state.setActiveApp(res.activeApp);
        if (res?.observation) {
          obs = context.lastObservation = res.observation;
          this.state.addObservation(obs);
        } else {
          obs = context.lastObservation = await this.executor.observe(context, {
            signal: stepSignal,
          });
          this.state.addObservation(obs);
        }
        this.state.completeStep(stepIdx, {
          outcome: res?.outcome || "",
          approvalState: res?.approvalState || "not_required",
        });
        stepHistory.push({
          action: step.action,
          submitAttempted: res?.submitAttempted === true,
          clicked: res?.clicked || "",
          outcome: res?.outcome || "",
        });
      } catch (stepErr) {
        const cleanErr = runSignal.aborted
          ? runSignal.reason?.message || "Task stopped"
          : stepErr?.message || "Step execution failed";
        this.state.failStep(stepIdx, cleanErr);
        runSignal.throwIfAborted();
        if (stepErr?.code === "AI_REJECTED_BEFORE_DISPATCH" && !replanned) {
          replanned = true;
          stepHistory.push({
            action: step.action,
            error:
              "Independent verifier rejected this proposal before dispatch. Propose a different action or stop.",
          });
          obs = null;
          continue;
        }
        forcedStatus = TaskStatus.BLOCKED;
        stopReason = cleanErr.startsWith("Blocked:")
          ? cleanErr
          : "Blocked: outcome uncertain. " + cleanErr;
        break;
      }
    }

    runSignal.throwIfAborted();
    if (forcedStatus !== TaskStatus.BLOCKED) {
      const previous = context.lastBrowserSnapshot;
      obs = await this.executor
        .observe(context, {
          signal: AbortSignal.any([
            runSignal,
            AbortSignal.timeout(this.perActionTimeoutMs),
          ]),
        })
        .catch(() => null);
      runSignal.throwIfAborted();
      const current = context.lastBrowserSnapshot;
      if (
        !obs ||
        obs.captchaDetected ||
        (previous &&
          (!current ||
            current.snapshotId <= previous.snapshotId ||
            current.activeTargetId !== previous.activeTargetId))
      ) {
        obs = null;
        forcedStatus = TaskStatus.BLOCKED;
        stopReason = "Blocked: fresh outcome unavailable";
      } else this.state.addObservation(obs);
    }
    const finalEvaluated = evaluate(obs);
    syncMilestones(finalEvaluated);
    const list = Object.values(finalEvaluated);
    const missingRequired = list.filter((m) => m.required && !m.verified);
    const verifiedList = list.filter((m) => m.verified);

    let outcomeStatus = forcedStatus;
    if (!outcomeStatus) {
      if (missingRequired.length === 0 && verifiedList.length > 0) {
        outcomeStatus = TaskStatus.COMPLETED;
      } else if (
        missingRequired.some((m) => m.outcomeWhenMissing === "blocked")
      ) {
        outcomeStatus = TaskStatus.BLOCKED;
      } else if (verifiedList.length > 0) {
        outcomeStatus = TaskStatus.PARTIALLY_COMPLETED;
      } else {
        outcomeStatus = TaskStatus.BLOCKED;
      }
    }
    if (outcomeStatus === TaskStatus.COMPLETED && missingRequired.length > 0) {
      outcomeStatus = missingRequired.some(
        (m) => m.outcomeWhenMissing === "blocked",
      )
        ? TaskStatus.BLOCKED
        : TaskStatus.PARTIALLY_COMPLETED;
    }

    if (
      (!list.some((m) => m.required) || context.unverifiedSubmission) &&
      outcomeStatus === TaskStatus.COMPLETED
    )
      outcomeStatus = TaskStatus.BLOCKED;
    if (
      outcomeStatus !== TaskStatus.COMPLETED &&
      forcedStatus !== TaskStatus.BLOCKED
    )
      stopReason = "";
    const milestoneSummary = list
      .map(
        (m) =>
          `${m.verified ? "✓" : "•"} ${m.label}${m.evidence ? ` (${m.evidence})` : ""}`,
      )
      .join("\n");
    const pageSummary = obs?.visibleText
      ? `\n\nObserved page (${obs.title || obs.url || "browser"}):\n${obs.visibleText.slice(0, 650)}`
      : "";
    const outcomeSummary = [
      stopReason ||
        (outcomeStatus === TaskStatus.COMPLETED
          ? `Completed "${plan.goal}".`
          : `${outcomeStatus}: Could not verify all requested milestones for "${plan.goal}".`),
      milestoneSummary ? `\nMilestones:\n${milestoneSummary}` : "",
      pageSummary,
    ]
      .filter(Boolean)
      .join("");

    this.state.setStatus(outcomeStatus, { summary: outcomeSummary });
    this.emit("done", {
      task: this.state.snapshot().current,
      summary: outcomeSummary,
    });
    return {
      taskId: task.id,
      status: outcomeStatus,
      summary: outcomeSummary,
      snapshot: this.state.snapshot().current,
    };
  }
}

module.exports = { AgentController, MAX_EXECUTION_MS, PER_ACTION_TIMEOUT_MS };
