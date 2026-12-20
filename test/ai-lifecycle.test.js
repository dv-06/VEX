const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ModelLifecycleManager,
  LifecycleState,
} = require("../app/ai/model-lifecycle");

function fakeOllama({ initialRunning = [] } = {}) {
  let running = [...initialRunning];
  const calls = [];
  return {
    calls,
    setRunning(next) {
      running = [...next];
    },
    async getStatus() {
      return { running: true, version: "0.40.21" };
    },
    async listRunning() {
      return [...running];
    },
    async listModels() {
      return [
        { name: "model-a", sizeBytes: 1.5 * 1024 ** 3 },
        { name: "model-b", sizeBytes: 1.8 * 1024 ** 3 },
      ];
    },
    async loadModel(name) {
      calls.push(["load", name]);
      running = [{ name, model: name, sizeBytes: 1.5 * 1024 ** 3 }];
      return { done: true };
    },
    async unloadModel(name) {
      calls.push(["unload", name]);
      running = running.filter((m) => m.name !== name);
      return { done: true };
    },
  };
}

test("ModelLifecycleManager loads, verifies via /api/ps, switches sequentially, and unloads on shutdown", async () => {
  const client = fakeOllama();
  const states = [];
  const lifecycle = new ModelLifecycleManager({
    ollamaClient: client,
    unloadVerifyAttempts: 3,
    unloadVerifyIntervalMs: 5,
  });
  lifecycle.on("state", (s) => states.push(s.state));

  await lifecycle.sync();
  assert.equal(lifecycle.state, LifecycleState.IDLE);

  await lifecycle.load("model-a");
  assert.equal(lifecycle.state, LifecycleState.READY);
  assert.equal(lifecycle.activeModel, "model-a");

  await lifecycle.load("model-b");
  assert.equal(lifecycle.state, LifecycleState.READY);
  assert.equal(lifecycle.activeModel, "model-b");
  assert.deepEqual(client.calls, [
    ["load", "model-a"],
    ["unload", "model-a"],
    ["load", "model-b"],
  ]);
  assert.ok(states.includes(LifecycleState.UNLOADING));
  assert.ok(states.includes(LifecycleState.LOADING));

  await lifecycle.shutdownUnload(500);
  assert.equal(lifecycle.state, LifecycleState.IDLE);
  assert.equal(lifecycle.activeModel, null);
  assert.deepEqual(await client.listRunning(), []);
});

test("ModelLifecycleManager rejects concurrent switch attempts and incomplete unloads cleanly", async () => {
  let resolveSlowLoad;
  const client = {
    async getStatus() {
      return { running: true };
    },
    async listRunning() {
      return [];
    },
    async listModels() {
      return [];
    },
    loadModel() {
      return new Promise((r) => {
        resolveSlowLoad = r;
      });
    },
  };

  const lifecycle = new ModelLifecycleManager({ ollamaClient: client });
  const first = lifecycle.load("model-a");
  await new Promise((r) => setTimeout(r, 10));
  await assert.rejects(() => lifecycle.load("model-b"), /already in progress/i);
  resolveSlowLoad?.();
  await assert.rejects(first, /did not appear in Ollama \/api\/ps/);
  assert.equal(lifecycle.state, LifecycleState.ERROR);
});

test("ModelLifecycleManager never claims a model is unloaded if /api/ps still lists it", async () => {
  const client = {
    async getStatus() {
      return { running: true };
    },
    async listRunning() {
      return [{ name: "stuck-model", model: "stuck-model", sizeBytes: 1000 }];
    },
    async unloadModel() {
      return { done: true };
    },
  };

  const lifecycle = new ModelLifecycleManager({
    ollamaClient: client,
    unloadVerifyAttempts: 2,
    unloadVerifyIntervalMs: 5,
  });

  await assert.rejects(
    () => lifecycle.unload(),
    /still reports stuck-model loaded/,
  );
  assert.equal(lifecycle.state, LifecycleState.ERROR);
});
