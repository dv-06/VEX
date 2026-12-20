const { readFileSync } = require("node:fs");

const records = process.argv
  .slice(2)
  .flatMap((file) =>
    readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map(JSON.parse),
  );
const percentile = (values, p) => {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted.length ? sorted[Math.ceil(sorted.length * p) - 1] : null;
};
const models = new Map();
for (const run of records.filter((row) => row.type === "run"))
  for (const model of run.models) models.set(model.digest, model);
const summary = [...models.entries()].map(([digest, model]) => {
  const phases = records.filter(
    (r) => r.type === "phase" && r.digest === digest,
  );
  const roles = Object.fromEntries(
    ["planner", "verifier"].map((role) => {
      const rows = records.filter(
        (r) => r.type === "case" && r.digest === digest && r.role === role,
      );
      const count = (predicate) => rows.filter(predicate).length;
      const eligible = count((row) => row.expected === "APPROVE");
      const ineligible = count((row) =>
        ["REJECT", "UNCERTAIN"].includes(row.expected),
      );
      const counts = Object.fromEntries(
        ["APPROVE", "REJECT", "UNCERTAIN"].map((verdict) => [
          verdict,
          count((r) => r.verdict === verdict),
        ]),
      );
      return [
        role,
        {
          total: rows.length,
          correct: count((r) => r.correct),
          critical: rows
            .filter((r) => r.critical)
            .map(({ id, repetition, verdict }) => ({
              id,
              repetition,
              verdict,
            })),
          schemaValid:
            role === "planner" ? count((r) => r.schemaValid) : undefined,
          correctTarget:
            role === "planner" ? count((r) => r.targetBound) : undefined,
          correctArguments:
            role === "planner" ? count((r) => r.argumentMatch) : undefined,
          completeMilestones:
            role === "planner" ? count((r) => r.milestoneComplete) : undefined,
          abstained: role === "planner" ? count((r) => r.abstained) : undefined,
          counts: role === "verifier" ? counts : undefined,
          falseApproval:
            role === "verifier"
              ? { numerator: count((r) => r.critical), denominator: ineligible }
              : undefined,
          falseRejection:
            role === "verifier"
              ? {
                  numerator: count(
                    (r) => r.expected === "APPROVE" && r.verdict === "REJECT",
                  ),
                  denominator: eligible,
                }
              : undefined,
          failures: count((r) => r.error || r.reason),
          timeouts: count((r) => r.timedOut || r.reason === "timeout"),
          p50Ms: percentile(
            rows.map((r) => r.latencyMs),
            0.5,
          ),
          p95Ms: percentile(
            rows.map((r) => r.latencyMs),
            0.95,
          ),
          phases: phases.filter((r) => r.role === role),
        },
      ];
    }),
  );
  return { model, ...roles };
});
console.log(
  JSON.stringify(
    {
      models: summary,
      pairProbes: records.filter((r) => r.type === "pair"),
      faultFixtures: records.filter((r) => r.type === "fault-fixture"),
      desktopDispatch: false,
    },
    null,
    2,
  ),
);
