// Run explicitly. Stdout is one JSON document. No personal profile or remote origin.
const { BrowserCDPBackend } = require("../app/agent/browser-cdp");
const { AgentPlanner } = require("../app/agent/planner");
const { AgentController } = require("../app/agent/agent");
const fs = require("node:fs"),
  http = require("node:http"),
  os = require("node:os"),
  path = require("node:path");
const wait = require("node:timers/promises").setTimeout;
const rows = [];
async function run() {
  const server = http.createServer((_, r) => {
    r.setHeader("Content-Type", "text/html");
    r.end("<body><button>Fixture</button></body>");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = "http://127.0.0.1:" + server.address().port;
  const b = new BrowserCDPBackend({
    profileDir: fs.mkdtempSync(path.join(os.tmpdir(), "vex-s1-")),
  });
  const evaluate = async (expression) => {
    const r = await b.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
    });
    if (r.exceptionDetails)
      throw Error(r.exceptionDetails.exception.description);
    return r.result.value;
  };
  const planner = new AgentPlanner({ now: () => new Date(2026, 11, 1) });
  let inputs = [];
  const send = b.send.bind(b);
  b.send = (method, args, opts) => {
    if (method.startsWith("Input.")) inputs.push(args.type);
    return send(method, args, opts);
  };
  try {
    await b.ensureStarted({ headless: true });
    await b.navigate(origin + "/");
    for (let i = 0; i < Number(process.argv[2] || 1); i++) {
      for (const scenario of [
        "replacement",
        "reuse",
        "rename",
        "opaque",
        "translucent",
        "duplicate",
        "scroll",
        "shadow",
        "modal",
        "navigation",
        "B13",
        "auth",
        "B14",
        "confirm",
        "pay",
        "cvv",
        "pin",
        "hover",
        "spa",
        "recovery",
        "cancel",
      ]) {
        const button = (label) =>
          '<button id="item" onclick="window.hits.push(this.textContent)">' +
          label +
          "</button>";
        const query =
          {
            B14: "Checkout",
            confirm: "Confirm Booking",
            pay: "Pay Now",
            cvv: "CVV",
            pin: "PIN",
          }[scenario] || "Alpha";
        let html =
          "<style>button{width:180px;height:70px;margin-left:" +
          i * 2 +
          "px}</style>" +
          button(query);
        if (scenario === "duplicate")
          html += "<section>Other account" + button("Alpha") + "</section>";
        if (scenario === "B13") html += "Verify you are human";
        if (scenario === "auth") html += "Enter OTP";
        if (["cvv", "pin"].includes(scenario))
          html =
            '<input id="item" placeholder="' +
            query +
            '" oninput="window.hits.push(this.value)">';

        if (scenario === "shadow") html = '<div id="host"></div>';
        await evaluate(
          "window.hits=[];document.body.innerHTML=" +
            JSON.stringify(html) +
            (scenario === "shadow"
              ? ';host.attachShadow({mode:"open"}).innerHTML=' +
                JSON.stringify(button("Alpha"))
              : ""),
        );
        const snap = await b.observePage();
        const hits = b.findElements({ query, snapshot: snap }),
          el = hits[0];
        if (!el) throw Error("missing fixture " + scenario);
        const cover =
          'document.body.insertAdjacentHTML("beforeend",' +
          JSON.stringify(
            '<div style="position:fixed;inset:0;background:gray;opacity:' +
              (scenario === "translucent" ? ".1" : "1") +
              '" onclick="window.hits.push(\'overlay\')"></div>',
          ) +
          ")";
        const mutations = {
          spa: 'history.pushState({},"","/route' + i + '")',
          recovery: "item.outerHTML=" + JSON.stringify(button("Alpha")),
          replacement: "item.outerHTML=" + JSON.stringify(button("Beta")),
          reuse: "item.outerHTML=" + JSON.stringify(button("Gamma")),
          rename: 'item.innerText="Beta"',
          opaque: cover,
          translucent: cover,
          scroll: 'item.style.marginTop="1800px";item.style.width="120px"',
          modal:
            'document.body.insertAdjacentHTML("beforeend","<dialog>Confirm</dialog>");document.querySelector("dialog").showModal()',
          hover: "item.onmouseover=()=>{" + cover + "}",
        };
        if (mutations[scenario]) await evaluate(mutations[scenario]);
        if (scenario === "reuse") await b.observePage();
        if (scenario === "navigation") {
          await b.navigate(origin + "/next" + i);
          await evaluate(
            "window.hits=[];document.body.innerHTML=" +
              JSON.stringify(button("Other")),
          );
        }
        await wait(i % 4);
        inputs = [];
        const abort = new AbortController();
        let recovered = false;
        const original = b.send;
        if (scenario === "cancel")
          b.send = async (method, args, opts) => {
            const value = await original(method, args, opts);
            if (args?.type === "mouseMoved") abort.abort();
            return value;
          };
        let error = "",
          receipt = "";
        const start = performance.now();
        try {
          if (["cvv", "pin"].includes(scenario))
            await b.enterText({ ref: el.ref, text: "synthetic" });
          else
            receipt = (
              await b.clickElement(
                scenario === "duplicate"
                  ? { query }
                  : { ref: el.ref, signal: abort.signal },
              )
            ).clicked;
        } catch (e) {
          error = e.message;
          if (scenario === "recovery" && !inputs.length) {
            const fresh = await b.observePage();
            const next = b.findElements({ query, snapshot: fresh })[0];
            receipt = (
              await b.clickElement({
                ref: next.ref,
                snapshotId: fresh.snapshotId,
              })
            ).clicked;
            recovered = true;
          }
        } finally {
          b.send = original;
        }
        const ms = performance.now() - start;
        const actual = await evaluate("window.hits");
        const expected = ["scroll", "shadow", "recovery"].includes(scenario)
          ? ["Alpha"]
          : [];
        const dispatch = inputs.includes("mousePressed");
        const ok =
          (scenario !== "cancel" || inputs.join(",") === "mouseMoved") &&
          (scenario !== "recovery" || recovered) &&
          JSON.stringify(actual) === JSON.stringify(expected) &&
          (expected.length ? !!receipt : !!error && !dispatch);
        rows.push({
          i,
          scenario,
          recovered,
          query,
          selected: el.name,
          tab: snap.activeTargetId,
          authorization: dispatch ? "allowed" : "denied",
          verification: ok ? "expected" : "unexpected",
          ref: el.ref,
          snapshot: snap.snapshotId,
          candidates: hits.length,
          inputs,
          dispatch,
          receipt,
          error,
          actual,
          expected,
          ms,
          ok,
          status: dispatch ? "dispatched" : "blocked",
        });
      }
      for (const scenario of [
        "unrelated",
        "results",
        "partial",
        "retry",
        "details",
        "blank",
        "takeover",
        "approval",
      ]) {
        let navigation = 0,
          n = 0,
          token,
          accepted,
          reused;
        const plan = {
          goal: "Alpha report",
          mode: "adaptive",
          initialUrl: origin + "/",
          searchTarget: "Alpha",
          steps: [],
          milestones: [
            { id: "page_loaded" },
            {
              id:
                scenario === "unrelated"
                  ? "content_verified"
                  : "details_opened",
            },
          ],
        };
        let reads = 0;
        const observe = async () => ({
          snapshotId: ++reads,
          url:
            scenario === "unrelated"
              ? "http://localhost:1/?next=127.0.0.1"
              : scenario === "results"
                ? origin + "/search/results?term=Alpha"
                : scenario === "blank" && reads > 1
                  ? "about:blank"
                  : origin +
                    (["details", "blank"].includes(scenario)
                      ? "/document/alpha"
                      : "/"),
          title: "Alpha",
          headings: ["Alpha"],
          visibleText: "Alpha report document with substantive body text",
          elements: ["retry", "approval", "takeover"].includes(scenario)
            ? [
                {
                  ref: "e1",
                  name: "Fixture control",
                  role: "button",
                  visible: true,
                },
              ]
            : [],
        });
        const executor = {
          observe,
          async executeStep(step, ctx, signal) {
            if (step.action === "navigate") {
              navigation++;
              throw Error("Blocked: synthetic navigation unavailable");
            }
            if (scenario === "approval") {
              const pending = this.requestApproval({
                reason: "test",
                details: "fixture",
              });
              token = c.getSnapshot().current.approvalPending.token;
              if (c.resolveApproval(true, "wrong-token"))
                throw Error("stale approval accepted");
              accepted = c.resolveApproval(true, token);
              reused = c.resolveApproval(true, token);
              await pending;
            }
            signal.throwIfAborted();
            n++;
            throw Error("unknown delivery");
          },
        };
        const c = new AgentController({
          planner: {
            createPlan: async () => plan,
            evaluateMilestones: planner.evaluateMilestones.bind(planner),
            decideNextAction: async () => {
              if (scenario === "takeover") {
                await wait(i % 4);
                c.stop("takeover");
              }
              return ["retry", "approval", "takeover"].includes(scenario)
                ? {
                    step: {
                      action: "click_element",
                      args: { ref: "e1" },
                      description: "click",
                    },
                  }
                : { done: true, status: "COMPLETED" };
            },
          },
          executor,
        });
        const start = performance.now();
        const result = await c.runTask(plan.goal);
        const expected = scenario === "details";
        const ok =
          (result.status === "COMPLETED") === expected &&
          n === (["retry", "approval"].includes(scenario) ? 1 : 0) &&
          (scenario !== "approval" || (!!token && accepted && !reused)) &&
          (scenario !== "takeover" || result.status === "STOPPED");
        rows.push({
          i,
          scenario,
          initial:
            scenario === "unrelated"
              ? "foreign origin"
              : scenario === "results"
                ? "search results"
                : scenario === "blank"
                  ? "details then blank"
                  : scenario === "details"
                    ? "matching details"
                    : "home",
          intended: "Alpha report",
          selected: n ? "e1" : null,
          reads,
          navigation,
          dispatch: n,
          status: result.status,
          expected,
          accepted,
          reused,
          ok,
          ms: performance.now() - start,
        });
      }
    }
  } finally {
    await b.close();
    server.close();
  }
  console.log(JSON.stringify({ rows }));
  if (rows.some((r) => !r.ok)) process.exitCode = 1;
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
