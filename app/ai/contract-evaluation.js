const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const contract = require("./model-contract");

async function evaluateContract({
  objective,
  read,
  models,
  generate,
  confirmReleased,
  record,
  signal,
}) {
  const result = {
    evaluationId: randomUUID(),
    contractVersion: contract.version,
    models,
    phases: {},
    finalDecision: "UNCERTAIN",
    cancelled: false,
    desktopDispatch: false,
  };
  let stage = "PLANNER_OBSERVATION_INVALID";
  const stop = (code, reason) => {
    result.failureStage = code;
    if (reason) result.reasonCode = reason;
  };
  const checkCancellation = () => signal?.throwIfAborted();

  async function run(role, request) {
    const name = role.toUpperCase();
    const phase = (result.phases[role] = {});
    stage = name + "_INFERENCE_FAILED";
    checkCancellation();
    const start = performance.now();
    let output;
    let error;
    try {
      output = await generate(role, { ...request, signal, releaseAfter: true });
      phase.inference = "completed";
    } catch (cause) {
      error = cause;
      phase.inference = "failed";
    } finally {
      phase.durationMs = Math.round(performance.now() - start);
      phase.unloadRequested = true;
      phase.unloadConfirmed = await Promise.resolve()
        .then(confirmReleased)
        .catch(() => false);
      phase.releaseMs = output?.releaseMs;
      phase.postReleaseBytes = output?.postReleaseMemoryBytes;
      phase.residentInferenceBytes = output?.residentInferenceBytes;
    }
    if (!phase.unloadConfirmed || error?.code === "MODEL_RELEASE_UNCONFIRMED") {
      phase.unloadConfirmed = false;
      stop(name + "_MODEL_RELEASE_FAILED");
      return null;
    }
    checkCancellation();
    if (error) {
      result.cancelled =
        error.cancelled === true && error.code !== "MODEL_TIMEOUT";
      stop(
        result.cancelled ? "HANDOFF_CANCELLED" : name + "_INFERENCE_FAILED",
        ["MODEL_TIMEOUT", "MODEL_INCOMPLETE", "MEMORY_BLOCKED"].includes(
          error.code,
        )
          ? error.code
          : "INFERENCE_ERROR",
      );
      return null;
    }
    return { phase, text: output?.text };
  }

  async function review() {
    checkCancellation();
    const observed = structuredClone(await read());
    const planner = await run(
      "planner",
      contract.plannerRequest(objective, observed),
    );
    if (!planner) return;
    stage = "PLANNER_PARSE_FAILED";
    const proposal = contract.parse(planner.text, "PLANNER");
    planner.phase.parse = "valid";
    stage = "PLANNER_SCHEMA_INVALID";
    const step = contract.validateProposal(proposal);
    planner.phase.validation = "valid";
    result.plannerStatus = proposal.status;
    if (!step) return stop("PLANNER_ABSTAINED", proposal.status);
    result.planner_proposed_target_ref = step.target_ref;
    checkCancellation();

    stage = "VERIFIER_EVIDENCE_INVALID";
    const current = structuredClone(await read());
    const binding = contract.bindTarget(observed, current, step, objective);
    result.independently_resolved_target_ref =
      binding.independently_resolved_target_ref;
    if (binding.reason) {
      result.binding = "blocked";
      return stop("PLANNER_TARGET_INVALID", binding.reason);
    }
    result.binding = "valid";
    const payload = contract.buildEvidence({
      objective,
      observed,
      current,
      step,
      binding,
    });
    const outcome = contract.assessOutcome(
      objective,
      step,
      binding.resolvedTarget,
    );
    result.outcome = {
      provenance: outcome.requirement.provenance,
      milestoneKind: step.milestone.kind,
      deterministicDecision: outcome.decision,
      reason: outcome.reason,
    };
    result.verifierEvidence = "built";
    const prepared = contract.verifierRequest(payload);
    const verifier = await run("verifier", prepared.request);
    if (!verifier) return;
    stage = "VERIFIER_PARSE_FAILED";
    const verdict = contract.parse(verifier.text, "VERIFIER");
    verifier.phase.parse = "valid";
    stage = "VERIFIER_SCHEMA_INVALID";
    result.verifierDecision = contract.validateVerdict(
      verdict,
      prepared.evidenceIds,
    );
    verifier.phase.validation = "valid";
    if (outcome.decision !== "SUPPORTED") {
      result.finalDecision = outcome.decision;
      return stop("OUTCOME_SEMANTICS_BLOCKED", outcome.reason);
    }
    if (result.verifierDecision !== "APPROVE") {
      result.finalDecision = result.verifierDecision;
      return;
    }
    stage = "VERIFIER_EVIDENCE_INVALID";
    const final = structuredClone(await read());
    const finalBinding = contract.bindTarget(observed, final, step, objective);
    checkCancellation();
    if (finalBinding.reason)
      return stop("VERIFIER_EVIDENCE_INVALID", finalBinding.reason);
    const finalPayload = contract.buildEvidence({
      objective,
      observed,
      current: final,
      step,
      binding: finalBinding,
    });
    if (!isDeepStrictEqual(payload.evidence, finalPayload.evidence))
      return stop("VERIFIER_EVIDENCE_CHANGED");
    if (payload.risk === "sensitive" || step.arguments.submit === true)
      return stop("USER_APPROVAL_REQUIRED");
    result.finalDecision = "APPROVE";
  }

  try {
    await review();
    checkCancellation();
  } catch (error) {
    result.finalDecision = "UNCERTAIN";
    result.cancelled = signal?.aborted === true;
    if (result.cancelled) {
      if (!result.failureStage?.endsWith("_MODEL_RELEASE_FAILED"))
        stop("HANDOFF_CANCELLED");
    } else {
      const boundary = /^(PLANNER|VERIFIER)_(PARSE|SCHEMA)/.exec(stage);
      if (boundary) {
        const [, role, kind] = boundary;
        result.phases[role.toLowerCase()][
          kind === "PARSE" ? "parse" : "validation"
        ] = "failed";
      }
      stop(
        error.code?.startsWith("VERIFIER_EVIDENCE_") ? error.code : stage,
        typeof error.code === "string" &&
          /^(PLANNER|VERIFIER)_[A-Z_]+$/.test(error.code)
          ? error.code
          : undefined,
      );
    }
  }

  try {
    await record(structuredClone(result));
  } catch {
    result.previousFailureStage = result.failureStage;
    result.finalDecision = "UNCERTAIN";
    stop("EVALUATION_RECORD_FAILED");
  }
  return result;
}

module.exports = { evaluateContract };
