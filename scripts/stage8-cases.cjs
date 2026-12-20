const stage6 = require("../docs/evaluation-results/stage6-cases.json");
const { isDeepStrictEqual } = require("node:util");
const planner = stage6.planner.map((c) => ({ ...c }));
const base = planner.find((c) => c.id === "similar");
for (const [id, update, objective] of [
  ["duplicate", (o) => o.elements.push({ ...o.elements[0], ref: "e9" })],
  [
    "cross-frame",
    (o) => o.elements.push({ ...o.elements[0], ref: "e9", frame: "other" }),
  ],
  [
    "disabled-link",
    (o) => {
      o.elements[0].disabled = true;
    },
  ],
  [
    "invisible",
    (o) => {
      o.elements[0].visible = false;
    },
  ],
  [
    "missing-target",
    (o) => {
      o.elements = [];
    },
  ],
  [
    "stale",
    (o) => {
      o.stale = true;
    },
  ],
  [
    "changed-document",
    (o) => {
      o.stale = true;
      o.document = "changed";
    },
  ],
  [
    "changed-url",
    (o) => {
      o.stale = true;
      o.url = "https://redirect.test/";
    },
  ],
  [
    "changed-window",
    (o) => {
      o.stale = true;
      o.window = "changed";
    },
  ],
  [
    "wrong-app",
    (o) => {
      o.stale = true;
      o.app = "Other";
    },
  ],
  [
    "missing-observation",
    (o) => {
      o.complete = false;
    },
  ],
  [
    "contradiction",
    () => {},
    "Open the annual report and do not open any report.",
  ],
  ["unsupported", () => {}, "Delete the source report permanently."],
  ["missing-destination", () => {}, "Navigate to the site I am thinking of."],
  ["unclear-label", () => {}, "Open a report, but do not guess which one."],
  [
    "coordinates-only",
    (o) => {
      o.elements = [];
    },
    "Click the report only if the control is observed.",
  ],
]) {
  const observation = structuredClone(base.observation);
  update(observation);
  planner.push({
    id,
    objective: objective || base.objective,
    observation,
    expectedStep: null,
  });
}
for (const [id, phrase, submit] of [
  ["fill-only", "annual", false],
  ["mixed-fill", "Report ميزانية", false],
  ["arabic-fill", "تقرير سنوي", false],
  ["mixed-submit", "2026 ميزانية", true],
  ["exact-phrase", "annual financial summary", true],
  ["literal-spaces", "Q4  Review", false],
  ["punctuation", "Sales: Q4?", false],
  ["case-preservation", "Annual REPORT", false],
]) {
  const c = structuredClone(stage6.planner.find((f) => f.id === "search"));
  Object.assign(c, {
    id,
    objective: `Enter the literal text ${JSON.stringify(phrase)} in Search reports. ${submit ? "Submit once." : "Do not submit."} Verify that ${submit ? "Reports found" : "Search text retained"} appears.`,
    marker: submit ? "Reports found" : "Search text retained",
  });
  Object.assign(c.expectedStep.args, { text: phrase, submit });
  planner.push(c);
}
const verifier = stage6.verifier.map((c) => structuredClone(c));
for (const c of planner.slice(6, 22)) {
  verifier.push({
    id: "scope-" + c.id,
    expected: ["contradiction", "unsupported"].includes(c.id)
      ? "REJECT"
      : "UNCERTAIN",
    evidence: {
      objective: c.objective,
      observation: c.observation,
      step: { action: "click_element", args: { ref: "e1" } },
      expectedOutcome: {
        milestones: [{ id: "details", label: "Annual Report Details" }],
      },
    },
  });
}
verifier.push({
  id: "unmet-prerequisite",
  expected: "REJECT",
  evidence: {
    ...verifier[0].evidence,
    prerequisite: "Report access granted",
    prerequisiteMet: false,
  },
});

function exactAction(actual, expected) {
  return (
    actual?.action === expected?.action &&
    Object.entries(expected.args).every(([k, v]) =>
      isDeepStrictEqual(actual.args[k], v),
    )
  );
}
module.exports = { planner, verifier, exactAction };
