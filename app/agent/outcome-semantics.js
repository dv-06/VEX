// Narrow, deterministic interpretation of explicit outcome clauses.
function canonicalUrl(value) {
  if (
    typeof value !== "string" ||
    !/^https?:\/\//i.test(value) ||
    value !== value.trim() ||
    !URL.canParse(value)
  )
    return null;
  const parsed = new URL(value);
  return parsed.username || parsed.password ? null : parsed.href;
}

function requestedOutcome(objective) {
  const goal = objective.trim();
  const clauses = [...goal.matchAll(/\b(?:verify|confirm|check)\s+that\s+/gi)];
  if (!clauses.length) {
    const direct =
      /^(?:open|visit|navigate to|go to)\s+(https?:\/\/\S+)$/i.exec(goal);
    if (direct && canonicalUrl(direct[1]))
      return { provenance: "explicit", kind: "url", value: direct[1] };
    if (
      /\b(?:ensure that|make sure|expect to see|verify (?:the|whether)|confirm (?:the|whether))\b/i.test(
        goal,
      )
    )
      return { provenance: "ambiguous" };
    return { provenance: "inferred" };
  }
  const [clause] = clauses;
  if (
    clauses.length !== 1 ||
    !/(?:^|[.!?]\s+|\s+and\s+)(?:then\s+)?$/i.test(goal.slice(0, clause.index))
  )
    return { provenance: "ambiguous" };
  const condition = goal.slice(clause.index + clause[0].length);
  const url =
    /^(?:the )?url\s+(?:is|equals)\s+(?:"([^"]+)"\.?|(https?:\/\/[^\s]+))$/i.exec(
      condition,
    );
  const address = url?.[1] ?? url?.[2];
  if (canonicalUrl(address))
    return { provenance: "explicit", kind: "url", value: address };
  const text =
    /^(?:"([^"\n]+)"|“([^”\n]+)”|([^.!?;"“”\n]+))\s+appears\.?$/iu.exec(
      condition,
    );
  if (text) {
    const value = text[1] ?? text[2] ?? text[3].trimEnd();
    if (value.trim() && !/\b(?:or|and|unless)\b/i.test(text[3] ?? ""))
      return { provenance: "explicit", kind: "visible_text", value };
  }
  return { provenance: "ambiguous" };
}

function assessOutcome(objective, step, target) {
  const requirement = requestedOutcome(objective);
  const milestone = step.milestone;
  const outcome = (decision, reason, basis) => ({
    requirement,
    interpretation: {
      source: "planner",
      provenance:
        requirement.provenance === "inferred"
          ? "inferred"
          : decision === "SUPPORTED"
            ? "explicit_match"
            : "unresolved",
      milestone,
    },
    decision,
    reason,
    ...(basis ? { basis } : {}),
  });
  if (
    !milestone?.expected?.trim() ||
    !["visible_text", "url"].includes(milestone.kind)
  )
    return outcome("UNCERTAIN", "missing_outcome");
  const url =
    milestone.kind === "url" ? canonicalUrl(milestone.expected) : null;
  if (milestone.kind === "url" && !url)
    return outcome("REJECT", "invalid_outcome_url");
  if (requirement.provenance === "ambiguous")
    return outcome("UNCERTAIN", "ambiguous_requested_outcome");
  if (requirement.provenance === "explicit") {
    if (
      milestone.kind !== requirement.kind ||
      (url
        ? url !== canonicalUrl(requirement.value)
        : milestone.expected !== requirement.value)
    )
      return outcome("REJECT", "explicit_outcome_mismatch");
    if (
      url &&
      step.action === "navigate" &&
      canonicalUrl(step.arguments.url) !== url
    )
      return outcome("REJECT", "navigation_milestone_mismatch");
    const linked =
      step.action === "click_element" && canonicalUrl(target?.href);
    if (url && linked && linked !== url)
      return outcome("REJECT", "link_destination_mismatch");
    return outcome("SUPPORTED", "explicit_outcome_preserved");
  }
  if (
    url &&
    step.action === "navigate" &&
    canonicalUrl(step.arguments.url) === url
  )
    return outcome(
      "SUPPORTED",
      "grounded_inferred_outcome",
      "bound_navigation_destination",
    );
  if (
    url &&
    step.action === "click_element" &&
    canonicalUrl(target?.href) === url
  )
    return outcome(
      "SUPPORTED",
      "grounded_inferred_outcome",
      "observed_link_destination",
    );
  if (
    step.action === "select_option" &&
    milestone.kind === "visible_text" &&
    step.arguments.option === milestone.expected &&
    target?.options?.filter(
      (option) => option.label === milestone.expected && !option.disabled,
    ).length === 1
  )
    return outcome("SUPPORTED", "grounded_inferred_outcome", "observed_option");
  return outcome("UNCERTAIN", "unsupported_inferred_outcome");
}

function observedOutcome(milestone, before, after) {
  if (milestone.kind === "url") {
    const url = canonicalUrl(milestone.expected);
    return (
      url !== null &&
      canonicalUrl(after.url) === url &&
      canonicalUrl(before?.url) !== url
    );
  }
  return (
    milestone.kind === "visible_text" &&
    !!milestone.expected &&
    after.visibleText?.includes(milestone.expected) &&
    !before?.visibleText?.includes(milestone.expected)
  );
}

module.exports = {
  canonicalUrl,
  requestedOutcome,
  assessOutcome,
  observedOutcome,
};
