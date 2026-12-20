const test = require("node:test");
const assert = require("node:assert/strict");
const { InferenceManager, trimHistory } = require("../app/ai/inference");

test("trimHistory caps message count and total character budget", () => {
  const longHistory = Array.from({ length: 20 }, (_, i) => ({
    role: i % 2 === 0 ? "user" : "assistant",
    content: `msg-${i}-` + "x".repeat(200),
  }));
  const trimmed = trimHistory(longHistory, 6, 450);
  assert.ok(trimmed.length <= 6);
  assert.ok(trimmed.length >= 2);
  assert.equal(trimmed[trimmed.length - 1].content.startsWith("msg-19-"), true);
});

test("InferenceManager handles text models, vision gating, streaming, cancellation, single-flight, and budget blocking", async () => {
  let allowInfer = true;
  let slowDeferred = null;

  const client = {
    async getModelDetails(name) {
      if (name === "text-model") {
        return { name, capabilities: ["completion"], supportsVision: false };
      }
      return {
        name,
        capabilities: ["completion", "vision"],
        supportsVision: true,
      };
    },
    async chatStream({ model, messages }, onEvent, signal) {
      if (model === "slow-model") {
        return new Promise((resolve, reject) => {
          slowDeferred = { resolve, reject };
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        });
      }
      onEvent?.({ delta: "chunk1 ", fullText: "chunk1 ", done: false });
      onEvent?.({ delta: "chunk2", fullText: "chunk1 chunk2", done: true });
      return {
        text: "chunk1 chunk2",
        done: true,
        doneReason: "stop",
        evalCount: 2,
        sentMessages: messages.length,
      };
    },
  };

  const lifecycle = {
    keepAlive: "5m",
    async ensureLoaded() {
      return { state: "READY" };
    },
    touchActivity() {},
  };

  const memoryBudget = {
    async canInfer() {
      return allowInfer
        ? { allowed: true, status: "normal" }
        : {
            allowed: false,
            status: "blocked",
            reason: "6.4 GB hard limit reached",
          };
    },
  };

  const inf = new InferenceManager({
    ollamaClient: client,
    lifecycle,
    memoryBudget,
  });

  // 1. Text-only model succeeds on text request
  const chunks = [];
  const textRes = await inf.generate(
    { model: "text-model", prompt: "Explain GQA", history: [] },
    (e) => chunks.push(e.delta),
  );
  assert.equal(textRes.text, "chunk1 chunk2");
  assert.deepEqual(chunks, ["chunk1 ", "chunk2"]);

  // 2. Text-only model rejected when requireVision = true
  await assert.rejects(
    () =>
      inf.generate({
        model: "text-model",
        prompt: "What is on screen?",
        requireVision: true,
      }),
    /does not advertise vision capability/i,
  );

  // 3. Vision model allowed with images
  const visRes = await inf.generate({
    model: "qwen3-vl:2b-instruct",
    prompt: "Describe image",
    images: ["ZmFrZQ=="],
  });
  assert.equal(visRes.text, "chunk1 chunk2");

  // 4. Memory budget block
  allowInfer = false;
  await assert.rejects(
    () => inf.generate({ model: "text-model", prompt: "Blocked prompt" }),
    /6\.4 GB hard limit/,
  );
  allowInfer = true;

  // 5. Single-flight + cancellation
  const runPromise = inf.generate({
    model: "slow-model",
    prompt: "Wait forever",
  });
  await new Promise((r) => setTimeout(r, 15));
  await assert.rejects(
    () => inf.generate({ model: "text-model", prompt: "Overlap" }),
    /already running/i,
  );
  assert.equal(inf.cancelActive("user stopped"), true);
  await assert.rejects(runPromise, /cancelled/i);
  assert.equal(inf.isBusy(), false);
  slowDeferred = null;
  const caller = new AbortController();
  const externalRun = inf.generate({
    model: "slow-model",
    prompt: "Cancel from the action controller",
    signal: caller.signal,
  });
  const cancelled = assert.rejects(externalRun, /cancelled/i);
  while (!slowDeferred) await new Promise((resolve) => setImmediate(resolve));
  caller.abort();
  await cancelled;
  assert.equal(inf.isBusy(), false);
});
