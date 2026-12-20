const { localModel } = require("../local-services");
const contract = require("./model-contract");

const SETTINGS_KEY = "agent.decisionModels.v1";
const roles = ["planner", "verifier"];
function decisionSettings(value = {}) {
  return Object.fromEntries(
    roles.map((role) => {
      const data = value?.[role] || {};
      const model = typeof data.model === "string" ? data.model.trim() : "";
      if (model && !localModel(model))
        throw Error("Enter a local Ollama model tag.");
      const contextLength = Number(data.contextLength ?? 2048);
      const temperature = Number(data.temperature ?? 0);
      const timeoutMs = Number(data.timeoutMs ?? 25000);
      if (
        !Number.isInteger(contextLength) ||
        contextLength < 1024 ||
        contextLength > 8192 ||
        !Number.isFinite(temperature) ||
        temperature < 0 ||
        temperature > 1 ||
        !Number.isInteger(timeoutMs) ||
        timeoutMs < 1000 ||
        timeoutMs > 90000
      )
        throw Error(
          "Choose context 1024–8192, temperature 0–1 and timeout 1000–90000 ms.",
        );
      return [role, { model, contextLength, temperature, timeoutMs }];
    }),
  );
}

const clip = (value, max = 300) =>
  typeof value === "string" ? value.slice(0, max) : undefined;

function compactObservation(obs) {
  if (!obs) return null;
  return {
    id: obs.snapshotId,
    window: obs.axWindowId || obs.activeTargetId,
    app: clip(obs.frontmostApp),
    url: clip(obs.url, 450),
    title: clip(obs.title),
    body: clip(obs.visibleText || obs.ocrText, 700),
    captcha: obs.captchaDetected === true,
    elements: (obs.elements || obs.axControls || [])
      .slice(0, 14)
      .map(targetEvidence),
  };
}

function targetEvidence(target) {
  if (!target) return null;
  return {
    ref: target.ref,
    snapshotId: target.snapshotId,
    options: Array.isArray(target.options)
      ? target.options.slice(0, 12).map(({ label, disabled }) => ({
          label: clip(label, 100),
          disabled: disabled === true,
        }))
      : undefined,
    role: clip(target.role, 40),
    name: clip(target.name, 100),
    disabled: target.disabled === true,
    visible: target.visible !== false,
    selected: target.selected === true,
  };
}

function verifierEvidence(input) {
  return {
    objective: clip(input.objective, 4000),
    proposal: { action: input.step.action, arguments: input.step.args },
    observation: compactObservation(input.observation),
    target: targetEvidence(input.target),
    nativeScope: input.nativeScope,
    recentSteps: (input.history || [])
      .slice(-5)
      .map(({ action, status, attempt }) => ({
        action,
        status,
        verification: attempt?.verificationState,
      })),
    safety: input.safety,
    expectedOutcome: input.expectedOutcome,
  };
}

class DecisionCoordinator {
  constructor({ store, inference, ollamaClient, makePlanner }) {
    Object.assign(this, { store, inference, ollamaClient, makePlanner });
  }

  getSettings() {
    return decisionSettings(
      this.store.getSetting(SETTINGS_KEY, null, { strict: true }),
    );
  }

  saveSettings(value) {
    const next = decisionSettings(value);
    if (next.planner.model && next.planner.model === next.verifier.model)
      throw Error("Choose distinct Planner and Verifier models.");
    this.store.setSetting(SETTINGS_KEY, next);
    return next;
  }

  async start(signal) {
    signal?.throwIfAborted();
    if (this.inference.isBusy())
      throw Error(
        "Blocked: an inference or model release is still in progress.",
      );
    const settings = this.getSettings();
    if (roles.some((role) => !settings[role].model))
      throw Error(
        "Blocked: configure Planner and Verifier in Settings → AI Models.",
      );
    if (settings.planner.model === settings.verifier.model)
      throw Error(
        "Blocked: Planner and Verifier must be distinct local models.",
      );
    const installed = await this.ollamaClient
      .listModels({ signal })
      .catch(() => {
        signal?.throwIfAborted();
        throw Error("Blocked: the local Ollama catalog is unavailable.");
      });
    const pair = roles.map((role) =>
      installed.find((item) => item.name === settings[role].model),
    );
    for (const [index, model] of pair.entries()) {
      if (!model)
        throw Error(
          `Blocked: the ${roles[index]} model is not installed locally.`,
        );
    }
    if (pair[0].digest && pair[0].digest === pair[1].digest)
      throw Error("Blocked: the configured tags refer to the same model.");
    const run = (role, request) => {
      const selected = settings[role];
      const requestSignal = request.signal
        ? AbortSignal.any([signal, request.signal].filter(Boolean))
        : signal;
      requestSignal?.throwIfAborted();
      return this.inference.generate({
        ...request,
        ...selected,
        signal: requestSignal,
        releaseAfter: true,
      });
    };
    const planner = this.makePlanner({
      inference: { generate: (request) => run("planner", request) },
      model: settings.planner.model,
    });
    return {
      planner,
      plannerModel: settings.planner.model,
      verify: (input, signal) =>
        reviewDecision(
          (request) => run("verifier", request),
          settings.verifier.model,
          input,
          signal,
        ),
    };
  }
}

async function reviewDecision(generate, model, input, signal) {
  try {
    let payload;
    let outcome;
    if (input.contractPlan) {
      const { observed, proposal, permittedDestination } = input.contractPlan;
      const current = contract.browserContractObservation(input.observation);
      const binding = contract.bindTarget(
        observed,
        current,
        proposal,
        input.objective,
        permittedDestination,
      );
      const action = contract.actionStep(proposal);
      if (
        binding.reason ||
        action.action !== input.step.action ||
        Object.entries(action.args).some(
          ([key, value]) => input.step.args[key] !== value,
        ) ||
        binding.independently_resolved_target_ref !==
          (input.target?.ref ?? null)
      )
        return {
          decision: "UNCERTAIN",
          model,
          reason: binding.reason || "proposal_changed",
        };
      outcome = contract.assessOutcome(
        input.objective,
        proposal,
        binding.resolvedTarget,
      );
      payload = contract.buildEvidence({
        objective: input.objective,
        observed,
        current,
        step: proposal,
        binding,
        risk: input.safety,
      });
    } else {
      const legacy = verifierEvidence(input);
      const { body, elements, ...scope } = legacy.observation || {};
      payload = {
        objective: legacy.objective,
        proposal: legacy.proposal,
        risk: legacy.safety,
        evidence: contract.evidenceEntries([
          ["scope", { ...scope, nativeScope: legacy.nativeScope }],
          ["target", { target: legacy.target, candidates: elements }],
          ["milestone", legacy.expectedOutcome ?? null],
        ]),
      };
    }
    const prepared = contract.verifierRequest(payload);
    const result = await generate({ ...prepared.request, signal });
    signal?.throwIfAborted();
    const decision = contract.validateVerdict(
      contract.parse(result.text, "VERIFIER"),
      prepared.evidenceIds,
    );
    return {
      decision:
        outcome && outcome.decision !== "SUPPORTED"
          ? outcome.decision
          : decision,
      ...(outcome && outcome.decision !== "SUPPORTED"
        ? { reason: outcome.reason }
        : {}),
      modelDecision: decision,
      model: model,
      latencyMs: result.latencyMs,
      releaseMs: result.releaseMs,
    };
  } catch (error) {
    signal?.throwIfAborted();
    return {
      decision: "UNCERTAIN",
      model: model,
      reason:
        {
          MODEL_RELEASE_UNCONFIRMED: "release_unconfirmed",
          MEMORY_BLOCKED: "memory_budget",
          MODEL_TIMEOUT: "timeout",
        }[error.code] ||
        (error.code?.startsWith("VERIFIER_")
          ? error.code
          : "verifier_inference_failed"),
    };
  }
}

module.exports = {
  DecisionCoordinator,
  reviewDecision,
  decisionSettings,
  compactObservation,
  verifierEvidence,
};
