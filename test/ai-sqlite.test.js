const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  VexStore,
  containsSensitiveInfo,
  SCHEMA_VERSION,
} = require("../app/ai/store");

test("VexStore migrates schema, persists conversations/messages/tasks across restart, and deduplicates retries", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vex-db-test-"));
  const dbPath = path.join(dir, "vex.db");

  try {
    const store1 = new VexStore(dbPath);
    assert.equal(store1.getSchemaVersion(), SCHEMA_VERSION);
    assert.equal(store1.checkIntegrity(), true);

    const conv = store1.createConversation({
      title: "Apple Silicon Check",
      mode: "home",
      modelName: "qwen3-vl:2b-instruct",
    });

    const m1 = store1.addMessage({
      conversationId: conv.id,
      role: "user",
      content: "Hello VEX",
      clientRequestId: "req-1",
    });
    const m1Retry = store1.addMessage({
      conversationId: conv.id,
      role: "user",
      content: "Hello VEX",
      clientRequestId: "req-1",
    });
    assert.equal(m1.id, m1Retry.id);

    store1.addMessage({
      conversationId: conv.id,
      role: "assistant",
      content: "Hello! Local inference is ready.",
      modelName: "qwen3-vl:2b-instruct",
      tokenCount: 8,
      latencyMs: 120,
    });

    const taskId = store1.createTask({
      conversationId: conv.id,
      mode: "computer",
      goal: "Scroll page",
      status: "completed",
    });
    store1.addTaskStep({
      taskId,
      stepIndex: 0,
      actionSummary: "scroll(dy=600)",
      approvalState: "auto",
      outcome: "ok",
    });

    const mem = store1.saveApprovedMemory({
      scope: "global",
      content: "Prefer concise bullet summaries.",
      sourceConvId: conv.id,
      approved: true,
    });
    assert.equal(mem.userApproved, 1);
    store1.close();

    // Reopen from disk and confirm persistence
    const store2 = new VexStore(dbPath);
    const list = store2.listConversations();
    assert.equal(list.length, 1);
    const reloaded = store2.getConversation(conv.id);
    assert.equal(reloaded.messages.length, 2);
    assert.equal(reloaded.messages[0].content, "Hello VEX");
    assert.equal(
      reloaded.messages[1].content,
      "Hello! Local inference is ready.",
    );
    assert.equal(store2.listTasks().length, 1);
    assert.equal(store2.listMemories().length, 1);
    assert.ok(store2.getStorageStats().dbBytes > 0);
    store2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("VexStore enforces explicit approval, sensitive-data exclusion, and Secure Input guard", () => {
  let secureActive = false;
  const store = new VexStore(":memory:", {
    secureInputActive: () => secureActive,
  });

  // Unapproved rejected
  assert.throws(
    () => store.saveApprovedMemory({ content: "Safe note", approved: false }),
    /without explicit user approval/i,
  );

  // Sensitive patterns rejected even if approved
  for (const sample of [
    "My password is hunter2",
    "Use OTP code 482910",
    "Banking PIN 4812 and CVV 991",
    "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc",
    "API key sk-proj-abcdefghijklmno12345",
    "-----BEGIN RSA PRIVATE KEY-----",
    "Card 4111 1111 1111 1111",
    "data:image/png;base64,iVBORw0KGgo=",
  ]) {
    assert.equal(
      containsSensitiveInfo(sample),
      true,
      `Expected sensitive match for: ${sample}`,
    );
    assert.throws(
      () => store.saveApprovedMemory({ content: sample, approved: true }),
      /Refused to store sensitive/,
    );
  }

  // Secure Input blocks storage
  secureActive = true;
  assert.throws(
    () =>
      store.saveApprovedMemory({ content: "Harmless note", approved: true }),
    /Secure Input is active/i,
  );
  secureActive = false;

  const saved = store.saveApprovedMemory({
    content: "Use 4 spaces in Python.",
    approved: true,
  });
  store.deleteMemory(saved.id);
  assert.equal(store.listMemories().length, 0);
  store.close();
});

test("VexStore migrates v1 DB to v2 and persists partially_completed and blocked task statuses", () => {
  const { DatabaseSync } = require("node:sqlite");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vex-db-mig-"));
  const dbPath = path.join(dir, "legacy.db");
  try {
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL, mode TEXT NOT NULL, model_name TEXT, workspace_path TEXT, archived INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, model_name TEXT, status TEXT NOT NULL, token_count INTEGER, latency_ms INTEGER, client_request_id TEXT, created_at INTEGER NOT NULL);
      CREATE TABLE tasks (id TEXT PRIMARY KEY, conversation_id TEXT, mode TEXT NOT NULL, goal TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'paused', 'awaiting_approval', 'completed', 'stopped', 'failed')), created_at INTEGER NOT NULL, completed_at INTEGER);
      CREATE TABLE task_steps (id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, step_index INTEGER NOT NULL, action_summary TEXT NOT NULL, approval_state TEXT NOT NULL, outcome TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE memory_entries (id TEXT PRIMARY KEY, scope TEXT NOT NULL, content TEXT NOT NULL, source_conv_id TEXT, user_approved INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      INSERT INTO tasks (id, mode, goal, status, created_at) VALUES ('old_t1', 'computer', 'Legacy task', 'completed', 1000);
      PRAGMA user_version = 1;
    `);
    legacy.close();

    const upgraded = new VexStore(dbPath);
    assert.equal(upgraded.getSchemaVersion(), 2);
    const tPartial = upgraded.createTask({
      mode: "computer",
      goal: "Check availability",
      status: "partially_completed",
    });
    const tBlocked = upgraded.createTask({
      mode: "computer",
      goal: "Blocked site",
      status: "blocked",
    });
    const tasks = upgraded.listTasks(10);
    assert.ok(tasks.some((t) => t.id === "old_t1" && t.status === "completed"));
    assert.ok(
      tasks.some(
        (t) => t.id === tPartial && t.status === "partially_completed",
      ),
    );
    assert.ok(tasks.some((t) => t.id === tBlocked && t.status === "blocked"));
    upgraded.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
