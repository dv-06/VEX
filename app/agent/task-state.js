const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");

const TaskStatus = {
  IDLE: "IDLE",
  PLANNING: "PLANNING",
  AWAITING_APPROVAL: "AWAITING_APPROVAL",
  EXECUTING: "EXECUTING",
  OBSERVING: "OBSERVING",
  PAUSED: "PAUSED",
  COMPLETED: "COMPLETED",
  PARTIALLY_COMPLETED: "PARTIALLY_COMPLETED",
  BLOCKED: "BLOCKED",
  FAILED: "FAILED",
  STOPPED: "STOPPED",
};

function mapStatusToDb(status) {
  switch (status) {
    case TaskStatus.PLANNING:
    case TaskStatus.IDLE:
      return "queued";
    case TaskStatus.AWAITING_APPROVAL:
      return "awaiting_approval";
    case TaskStatus.EXECUTING:
    case TaskStatus.OBSERVING:
      return "running";
    case TaskStatus.PAUSED:
      return "paused";
    case TaskStatus.COMPLETED:
      return "completed";
    case TaskStatus.PARTIALLY_COMPLETED:
      return "partially_completed";
    case TaskStatus.BLOCKED:
      return "blocked";
    case TaskStatus.STOPPED:
      return "stopped";
    case TaskStatus.FAILED:
    default:
      return "failed";
  }
}

class TaskStateManager extends EventEmitter {
  constructor({ store = null } = {}) {
    super();
    this.store = store;
    this.current = null;
    this.history = [];
  }

  startTask({ goal, category = "desktop_task", conversationId = null }) {
    const taskId = `task_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const task = {
      id: taskId,
      conversationId,
      goal,
      category,
      status: TaskStatus.PLANNING,
      steps: [],
      currentStepIndex: -1,
      activeApp: "",
      observations: [],
      milestones: [],
      recentActions: [],
      approvalPending: null,
      error: "",
      summary: "",
      createdAt: Date.now(),
      completedAt: null,
    };
    this.current = task;
    this.history.unshift(task);
    this.history = this.history.slice(0, 20);
    if (this.store && !this.store.closed) {
      try {
        this.store.createTask({
          id: taskId,
          conversationId,
          mode: "computer",
          goal,
          status: "queued",
        });
      } catch {}
    }
    this.#emitUpdate();
    return task;
  }

  setPlan(steps, milestones = []) {
    if (!this.current) return;
    this.current.steps = steps.map((s, idx) => ({
      index: idx,
      action: s.action,
      args: s.args,
      description: s.description,
      risk: s.risk,
      status: "pending",
      outcome: "",
      error: "",
    }));
    if (Array.isArray(milestones) && milestones.length) {
      this.current.milestones = milestones.map((m) => ({ ...m }));
    }
    this.setStatus(TaskStatus.EXECUTING);
  }

  appendStep(step) {
    if (!this.current) return -1;
    const index = this.current.steps.length;
    this.current.steps.push({
      index,
      action: step.action,
      args: step.args || {},
      description: step.description || step.action,
      risk: step.risk || "read_only",
      status: "pending",
      outcome: "",
      error: "",
    });
    this.#emitUpdate();
    return index;
  }

  setStatus(status, extra = {}) {
    if (!this.current) return;
    this.current.status = status;
    Object.assign(this.current, extra);
    if (
      [
        TaskStatus.COMPLETED,
        TaskStatus.PARTIALLY_COMPLETED,
        TaskStatus.BLOCKED,
        TaskStatus.FAILED,
        TaskStatus.STOPPED,
      ].includes(status)
    ) {
      this.current.completedAt = Date.now();
      this.current.approvalPending = null;
    }
    if (this.store && !this.store.closed) {
      try {
        this.store.updateTaskStatus(this.current.id, mapStatusToDb(status));
      } catch {}
    }
    this.#emitUpdate();
  }

  setActiveApp(appName) {
    if (!this.current || !appName) return;
    this.current.activeApp = appName;
    this.#emitUpdate();
  }

  beginStep(index) {
    if (!this.current) return;
    this.current.currentStepIndex = index;
    const step = this.current.steps[index];
    if (step) step.status = "running";
    this.setStatus(TaskStatus.EXECUTING);
  }

  requestApproval(index, reason, details, token) {
    if (!this.current) return;
    const step = this.current.steps[index];
    if (step) step.status = "awaiting_approval";
    this.current.approvalPending = { stepIndex: index, reason, details, token };
    this.setStatus(TaskStatus.AWAITING_APPROVAL);
  }

  completeStep(index, { outcome = "", approvalState = "not_required" } = {}) {
    if (!this.current) return;
    const step = this.current.steps[index];
    if (step) {
      const uncertain = step.attempt?.phase === "uncertain";
      step.status = uncertain ? "uncertain" : "completed";
      step.outcome = uncertain
        ? "Input may have been dispatched. Outcome unconfirmed."
        : outcome;
      this.current.recentActions.unshift(
        `${step.action}: ${step.outcome || step.description}`,
      );
      this.current.recentActions = this.current.recentActions.slice(0, 15);
      if (this.store && !this.store.closed) {
        try {
          this.store.addTaskStep({
            taskId: this.current.id,
            stepIndex: index,
            actionSummary: `${step.action} — ${step.description}`.slice(0, 200),
            approvalState:
              step.attempt?.approvalState === "approved"
                ? "approved"
                : approvalState,
            outcome: uncertain ? "blocked" : "ok",
          });
        } catch {}
      }
    }
    this.current.approvalPending = null;
    this.#emitUpdate();
  }

  failStep(index, errorMsg, approvalState = "not_required") {
    if (!this.current) return;
    const step = this.current.steps[index];
    if (step) {
      step.status = "failed";
      step.error = errorMsg;
      if (this.store && !this.store.closed) {
        try {
          this.store.addTaskStep({
            taskId: this.current.id,
            stepIndex: index,
            actionSummary: `${step.action} — ${errorMsg}`.slice(0, 200),
            approvalState:
              step.attempt?.approvalState === "denied"
                ? "denied"
                : approvalState,
            outcome: "error",
          });
        } catch {}
      }
    }
    this.current.approvalPending = null;
    this.#emitUpdate();
  }

  setAttempt(index, attempt) {
    const step = this.current?.steps[index];
    if (step) step.attempt = { ...attempt };
    this.#emitUpdate();
  }

  addObservation(obs) {
    if (!this.current || !obs) return;
    this.current.observations.push({
      at: Date.now(),
      ...obs,
    });
    if (this.current.observations.length > 12) {
      this.current.observations.shift();
    }
    this.#emitUpdate();
  }

  setMilestone(milestone) {
    if (!this.current || !milestone?.id) return;
    const idx = this.current.milestones.findIndex(
      (item) => item.id === milestone.id,
    );
    if (idx >= 0) this.current.milestones[idx] = { ...milestone };
    else this.current.milestones.push({ ...milestone });
    this.#emitUpdate();
  }

  snapshot() {
    const active = this.current;
    return {
      current: active
        ? {
            ...active,
            steps: active.steps.map((s) => ({ ...s })),
            recentActions: [...active.recentActions],
            observations: [...active.observations],
            milestones: active.milestones.map((milestone) => ({
              ...milestone,
            })),
          }
        : null,
      history: this.history.slice(0, 10).map((t) => ({
        id: t.id,
        goal: t.goal,
        status: t.status,
        stepCount: t.steps.length,
        activeApp: t.activeApp,
        summary: t.summary,
        createdAt: t.createdAt,
        completedAt: t.completedAt,
      })),
    };
  }

  #emitUpdate() {
    this.emit("update", this.snapshot());
  }
}

module.exports = { TaskStateManager, TaskStatus };
