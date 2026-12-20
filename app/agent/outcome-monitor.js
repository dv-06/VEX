const { verifyNativeFixtureReadback } = require("../controls/native-fixture-preflight");
const { observedOutcome } = require("./outcome-semantics");
function normalizeTokens(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function dropdowns(plan, observation) {
  if (observation?.url !== plan.initialUrl) return [];
  return (observation.elements || []).filter(
    (e) =>
      e.visible &&
      !e.disabled &&
      e.tag === "select" &&
      e.name.trim().toLowerCase() === plan.dropdown.label.toLowerCase(),
  );
}
function evaluateMilestones(plan, observation, context = {}) {
  const out = Object.create(null);
  const url = String(observation?.url || "");
  const title = normalizeTokens(observation?.title || "");
  const headings = normalizeTokens((observation?.headings || []).join(" "));
  const visible = normalizeTokens(
    `${observation?.title || ""} ${observation?.visibleText || ""} ${observation?.ocrText || ""}`,
  );
  const elements = Array.isArray(observation?.elements)
    ? observation.elements
    : [];

  const location = URL.canParse(url) ? new URL(url) : null;
  const expected = URL.canParse(plan.initialUrl)
    ? new URL(plan.initialUrl)
    : null;
  for (const m of plan.milestones || []) {
    const prev = {
      id: m.id,
      label: m.label,
      required: m.required !== false,
      outcomeWhenMissing: m.outcomeWhenMissing || "partial",
      verified: false,
      evidence: "",
    };

    out[m.id] = prev;
    if (
      !location ||
      !expected ||
      !/^https?:$/.test(expected.protocol) ||
      location.origin !== expected.origin ||
      observation?.captchaDetected ||
      observation?.readyState === "loading" ||
      /sign in to continue|authentication required|access denied|page not found/i.test(
        visible,
      )
    )
      continue;
    if (m.id === "page_loaded") {
      const onPage = Boolean(
        (visible.length > 15 ||
          (plan.dropdown && dropdowns(plan, observation).length === 1)) &&
        observation?.visibleText?.trim(),
      );
      if (onPage) {
        prev.verified = true;
        prev.evidence = `Loaded ${url} (${observation.title || "page ready"})`;
      }
    } else if (m.id === "option_selected" && plan.dropdown) {
      const matches = dropdowns(plan, observation);
      const el = matches[0];
      if (
        out.page_loaded?.verified &&
        matches.length === 1 &&
        el.options?.filter((o) => o.label === plan.dropdown.option).length ===
          1 &&
        el.options[el.selectedIndex]?.label === plan.dropdown.option &&
        !el.options[el.selectedIndex].disabled
      ) {
        prev.verified = true;
        prev.evidence = el.name + " = " + plan.dropdown.option;
      }
    } else if (m.id === "content_verified") {
      if (
        out.page_loaded?.verified &&
        location.pathname === expected.pathname &&
        location.search === expected.search &&
        location.hash === expected.hash &&
        observation.visibleText.trim().length > 20 &&
        !!(title || headings)
      ) {
        prev.verified = true;
        prev.evidence = `${observation.title || url}: ${String(observation.visibleText || "").slice(0, 180)}`;
      }
    } else if (m.id === "search_results") {
      const tokens = normalizeTokens(plan.searchTarget)
        .split(" ")
        .filter((t) => t.length >= 3);
      const matched =
        out.page_loaded?.verified &&
        location.href === expected.href &&
        tokens.every((t) => visible.includes(t)) &&
        tokens.length > 0 &&
        elements.some(
          (e) =>
            e.role === "link" &&
            e.visible &&
            tokens.every((t) => normalizeTokens(e.name).includes(t)),
        );
      if (matched) {
        prev.verified = true;
        prev.evidence = `Search results visible on ${url} for "${plan.searchTarget}"`;
      }
    } else if (m.id === "target_searched") {
      const tokens = normalizeTokens(plan.searchTarget)
        .split(" ")
        .filter((t) => t.length >= 2);
      if (
        tokens.length &&
        out.page_loaded?.verified &&
        elements.some(
          (e) =>
            e.visible &&
            tokens.every((t) => normalizeTokens(e.name).includes(t)),
        )
      ) {
        prev.verified = true;
        prev.evidence = `Search active/results matched for "${plan.searchTarget}"`;
      }
    } else if (m.id === "details_opened") {
      const tokens = normalizeTokens(plan.searchTarget)
        .split(" ")
        .filter((t) => t.length >= 2);
      const listPage =
        /(?:^|\/)(?:explore|search|results?|find|listings?)(?:[./_-]|$)/i.test(
          location.pathname,
        ) ||
        /[?&](?:q|query|search|term|cat)=/i.test(location.search) ||
        /\bsearch results?\b/i.test(visible);
      const matchingHeading = (observation.headings || []).some((h) =>
        tokens.every((t) => normalizeTokens(h).split(" ").includes(t)),
      );
      if (
        out.page_loaded?.verified &&
        tokens.length &&
        !listPage &&
        location.pathname !== expected.pathname &&
        matchingHeading &&
        tokens.every((t) =>
          normalizeTokens(observation.visibleText).split(" ").includes(t),
        )
      ) {
        prev.verified = true;
        prev.evidence = `Opened "${observation.title || url}" at ${url}`;
        if (out.target_searched) {
          out.target_searched.verified = true;
          out.target_searched.evidence ||= `Navigated to ${url}`;
        }
      }
    } else if (m.id === "date_selected" && plan.requestedDate) {
      const dayStr = String(plan.requestedDate.day);
      const monthShort = plan.requestedDate.monthShort.toLowerCase();
      const monthLong = plan.requestedDate.monthLong.toLowerCase();
      const selectedDateEl = elements.find((e) => {
        if (!e.selected) return false;
        const n = normalizeTokens(e.name);
        return (
          new RegExp(`\\b${dayStr}\\b`).test(n) &&
          (n.includes(monthShort) || n.includes(monthLong))
        );
      });
      if (selectedDateEl) {
        prev.verified = true;
        prev.evidence = `Selected ${plan.requestedDate.displayLabel}`;
      }
    } else if (m.id === "showtimes_inspected") {
      const rawText = String(observation?.visibleText || "");
      const hasTimes = /\b(?:1[0-2]|0?[1-9]):[0-5]\d\s*(?:am|pm)\b/i.test(
        rawText,
      );
      const hasShowStatus =
        /\b(?:coming\s+soon|releases?\s+on|not\s+released|no\s+shows?\s+available)\b/i.test(
          rawText,
        );
      if (
        out.details_opened?.verified &&
        (!plan.requestedDate || out.date_selected?.verified) &&
        (hasTimes || hasShowStatus)
      ) {
        prev.verified = true;
        prev.evidence = hasTimes
          ? "Observed live showtime listings on page"
          : "Observed ticket/release availability status on page";
      }
    }

    out[m.id] = prev;
  }
  context.milestones = out;
  return out;
}

const Outcome = Object.freeze({
  SUCCESS: "VERIFIED_SUCCESS",
  FAILURE: "VERIFIED_FAILURE",
  UNCERTAIN: "UNCERTAIN",
});

class OutcomeMonitor {
  classifyNativeFixture(before, evidence, settledUs) {
    return verifyNativeFixtureReadback(before, evidence?.observation, evidence?.scope, settledUs) === "verified"
      ? Outcome.SUCCESS
      : Outcome.UNCERTAIN;
  }

  evaluateMilestones(plan, observation, context) {
    return evaluateMilestones(plan, observation, context);
  }

  acceptMilestone(result, observation) {
    return Boolean(
      result?.milestone?.verified &&
      result.milestone.evidence &&
      result.observation &&
      result.observation === observation &&
      !observation.captchaDetected,
    );
  }

  classify({
    step,
    target,
    before,
    after,
    result,
    milestones,
    expectedMilestone,
    outcomeBasis,
    skill,
  }) {
    if (skill?.id === "list") {
      const listing = result?.listing;
      return Array.isArray(listing?.entries) &&
        listing.entries.length <= 100 &&
        typeof listing.truncated === "boolean" &&
        listing.entries.every(
          (entry) => typeof entry?.name === "string" && entry.type === "file",
        )
        ? Outcome.SUCCESS
        : Outcome.UNCERTAIN;
    }
    if (
      skill?.capability === "browser" &&
      (!before ||
        !after ||
        after.frameId !== before.frameId ||
        (skill.id === "select" && after.loaderId !== before.loaderId))
    )
      return Outcome.UNCERTAIN;
    if (!after || after.captchaDetected || after.readyState === "loading")
      return Outcome.UNCERTAIN;
    // An inferred option outcome requires the existing exact selected-option readback below.
    const optionReadback =
      outcomeBasis === "observed_option" && step.action === "select_option";
    if (
      expectedMilestone &&
      !optionReadback &&
      !observedOutcome(expectedMilestone, before, after)
    )
      return Outcome.UNCERTAIN;
    if (
      before &&
      (!after.snapshotId ||
        after.snapshotId <= before.snapshotId ||
        before.activeTargetId !== after.activeTargetId ||
        before.browserPid !== after.browserPid)
    )
      return Outcome.UNCERTAIN;
    if (
      ["open_application", "focus_application"].includes(step.action) &&
      typeof after.frontmostApp === "string" &&
      after.frontmostApp.toLowerCase() === step.args.app.toLowerCase()
    )
      return Outcome.SUCCESS;
    if (["navigate", "open_url"].includes(step.action) && after.snapshotId) {
      const expected =
        URL.canParse(step.args.url) && new URL(step.args.url).href;
      if (after.url !== expected) return Outcome.UNCERTAIN;
      if (
        step.args.waitForText &&
        !after.visibleText?.includes(step.args.waitForText)
      )
        return Outcome.UNCERTAIN;
      if (after.visibleText?.trim()) return Outcome.SUCCESS;
    }
    if (
      step.action === "select_option" &&
      target &&
      after.snapshotId &&
      after.url === before?.url
    ) {
      const controls = after.elements?.filter(
        (el) =>
          el.tag === "select" &&
          el.name === target.name &&
          el.visible &&
          !el.disabled,
      );
      if (controls?.length !== 1) return Outcome.UNCERTAIN;
      const control = controls[0];
      const matches = control.options?.filter(
        (item) => item.label === step.args.option && !item.disabled,
      );
      if (matches?.length !== 1 || !control.options[control.selectedIndex])
        return Outcome.UNCERTAIN;
      return control.options[control.selectedIndex].label === step.args.option
        ? Outcome.SUCCESS
        : Outcome.FAILURE;
    }
    if (
      step.action === "enter_text" &&
      !step.args.submit &&
      before &&
      result?.valueVerified &&
      after.backend === "browser_cdp"
    )
      return Outcome.SUCCESS;
    if (
      before &&
      milestones &&
      Object.values(milestones).some((m) => m.required && m.verified) &&
      (step.action === "click_element" ||
        (step.action === "enter_text" && step.args.submit))
    )
      return Outcome.SUCCESS;
    return Outcome.UNCERTAIN;
  }
}

module.exports = {
  Outcome,
  OutcomeMonitor,
  evaluateMilestones,
  normalizeTokens,
  dropdowns,
};
