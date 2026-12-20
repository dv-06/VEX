const test = require("node:test");
const assert = require("node:assert/strict");
const { OllamaClient } = require("../app/ai/ollama-client");

function jsonRes(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function ndjsonRes(lines, delayMs = 0) {
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      for (const line of lines) {
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        controller.enqueue(enc.encode(line + "\n"));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "application/x-ndjson" },
  });
}

test("OllamaClient rejects remote non-loopback hosts", () => {
  assert.throws(
    () => new OllamaClient({ baseUrl: "http://192.168.1.25:11434" }),
    /Remote Ollama hosts are disabled/,
  );
  assert.doesNotThrow(
    () => new OllamaClient({ baseUrl: "http://127.0.0.1:11434" }),
  );
});

test("OllamaClient reports offline status and recovers when daemon starts", async () => {
  let online = false;
  const client = new OllamaClient({
    probeInstalled: () => ({
      installed: true,
      binaryPath: "/opt/homebrew/bin/ollama",
    }),
    request: async (url, init) => {
      assert.equal(init.redirect, "error");
      if (!online) throw Error("ECONNREFUSED");
      if (url.endsWith("/api/version")) return jsonRes({ version: "0.40.21" });
      throw Error("unexpected");
    },
  });

  const down = await client.getStatus();
  assert.equal(down.installed, true);
  assert.equal(down.running, false);
  assert.match(down.error, /not running/i);

  online = true;
  const up = await client.getStatus();
  assert.equal(up.running, true);
  assert.equal(up.version, "0.40.21");
});

test("OllamaClient discovers local models, strips cloud tags, and inspects capabilities", async () => {
  const client = new OllamaClient({
    request: async (url, init) => {
      if (url.endsWith("/api/tags")) {
        return jsonRes({
          models: [
            {
              name: "qwen3-vl:2b-instruct",
              size: 1930000000,
              details: { parameter_size: "1.7B", quantization_level: "Q4_K_M" },
            },
            { name: "qwen3-coder:480b-cloud", size: 0 },
          ],
        });
      }
      if (url.endsWith("/api/show")) {
        const body = JSON.parse(init.body);
        if (body.model === "qwen3-vl:2b-instruct") {
          return jsonRes({
            capabilities: ["completion", "vision", "tools"],
            details: {
              family: "qwen3vl",
              parameter_size: "1.7B",
              quantization_level: "Q4_K_M",
            },
            model_info: { "qwen3vl.context_length": 32768 },
          });
        }
      }
      throw Error("unexpected");
    },
  });

  const list = await client.listModels({ includeDetails: true });
  assert.equal(list.length, 1);
  assert.equal(list[0].name, "qwen3-vl:2b-instruct");
  assert.deepEqual(list[0].capabilities, ["completion", "vision", "tools"]);
  assert.equal(list[0].contextLength, 32768);
});

test("OllamaClient rejects remote_host / remote_model in /api/show and malformed JSON", async () => {
  const client = new OllamaClient({
    request: async (url) => {
      if (url.endsWith("/api/show")) {
        return jsonRes({
          remote_host: "https://ollama.com",
          capabilities: ["completion"],
        });
      }
      if (url.endsWith("/api/ps")) {
        return new Response("not-json", { status: 200 });
      }
      return jsonRes({}, 500);
    },
  });

  await assert.rejects(
    () => client.getModelDetails("llama3.2:3b"),
    /cloud models are disabled/i,
  );
  await assert.rejects(() => client.listRunning(), /malformed JSON/i);
});

test("OllamaClient streams NDJSON deltas and handles malformed packets cleanly", async () => {
  const client = new OllamaClient({
    request: async () =>
      ndjsonRes([
        JSON.stringify({ message: { content: "Hello " }, done: false }),
        JSON.stringify({ message: { content: "VEX" }, done: false }),
        JSON.stringify({
          message: { content: "!" },
          done: true,
          eval_count: 3,
          done_reason: "stop",
        }),
      ]),
  });

  const deltas = [];
  const res = await client.chatStream(
    {
      model: "qwen3-vl:2b-instruct",
      messages: [{ role: "user", content: "hi" }],
    },
    (evt) => deltas.push(evt.delta),
  );
  assert.equal(res.text, "Hello VEX!");
  assert.equal(res.evalCount, 3);
  assert.deepEqual(deltas, ["Hello ", "VEX", "!"]);

  const badClient = new OllamaClient({
    request: async () => ndjsonRes(["{broken json"]),
  });
  await assert.rejects(
    () =>
      badClient.chatStream({
        model: "qwen3-vl:2b-instruct",
        messages: [{ role: "user", content: "hi" }],
      }),
    /malformed NDJSON/i,
  );
});

test("OllamaClient handles streaming timeouts cleanly", async () => {
  const client = new OllamaClient({
    request: async (_, init) =>
      new Promise((_, reject) => {
        init.signal.addEventListener(
          "abort",
          () => reject(init.signal.reason),
          { once: true },
        );
      }),
  });

  await assert.rejects(
    () =>
      client.chatStream({
        model: "qwen3-vl:2b-instruct",
        messages: [{ role: "user", content: "hi" }],
        timeoutMs: 40,
      }),
    /more than/,
  );
});
