const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const SCHEMA_VERSION = 2;

const SENSITIVE_PATTERNS = [
  /\b(?:password|passcode|passphrase)\b\s*[:=is]*/i,
  /\b(?:otp|2fa|two[- ]factor|one[- ]time[- ](?:code|password|pin))\b/i,
  /\b(?:cvv|cvc|pin\s*(?:code|number)?)\b/i,
  /\b(?:api[_ -]?key|secret[_ -]?key|access[_ -]?token|refresh[_ -]?token|private[_ -]?key)\b/i,
  /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/i,
  /\b(?:sk-(?:proj-|or-|tr-v1-)?[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z\-_]{20,}|vck_[A-Za-z0-9_-]{12,})\b/,
  /-----BEGIN\s+(?:[A-Z ]+\s+)?PRIVATE KEY-----/,
  /data:image\/[a-zA-Z0-9.+-]+;base64,/i,
  /\b(?:\d[ -]*?){13,19}\b/,
];

function containsSensitiveInfo(text) {
  if (typeof text !== "string" || !text.trim()) return false;
  return SENSITIVE_PATTERNS.some((pattern) => pattern.test(text));
}

function makeId(prefix = "id") {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(5).toString("hex")}`;
}

class VexStore {
  constructor(dbPath, { secureInputActive = () => false } = {}) {
    if (!dbPath || typeof dbPath !== "string") {
      throw Error("SQLite database path is required.");
    }
    this.dbPath = dbPath;
    this.secureInputActive = secureInputActive;
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.closed = false;
    this.integrityOk = false;
    this.#init();
  }

  #init() {
    this.db.exec("PRAGMA foreign_keys = ON;");
    if (this.dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
      this.db.exec("PRAGMA synchronous = NORMAL;");
    }
    this.#migrate();
    this.integrityOk = this.checkIntegrity();
    this.#prepareStatements();
  }

  #migrate() {
    const versionRow = this.db.prepare("PRAGMA user_version").get();
    let version = Number(versionRow?.user_version || 0);
    if (version < 1) {
      this.db.exec("BEGIN;");
      try {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS conversations (
            id              TEXT PRIMARY KEY,
            title           TEXT NOT NULL,
            mode            TEXT NOT NULL CHECK (mode IN ('home', 'conversation', 'computer', 'study', 'developer')),
            model_name      TEXT,
            workspace_path  TEXT,
            archived        INTEGER NOT NULL DEFAULT 0,
            created_at      INTEGER NOT NULL,
            updated_at      INTEGER NOT NULL
          );

          CREATE TABLE IF NOT EXISTS messages (
            id                TEXT PRIMARY KEY,
            conversation_id   TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
            role              TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
            content           TEXT NOT NULL,
            model_name        TEXT,
            status            TEXT NOT NULL DEFAULT 'complete' CHECK (status IN ('streaming', 'complete', 'cancelled', 'error')),
            token_count       INTEGER,
            latency_ms        INTEGER,
            client_request_id TEXT,
            created_at        INTEGER NOT NULL
          );

          CREATE TABLE IF NOT EXISTS tasks (
            id              TEXT PRIMARY KEY,
            conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
            mode            TEXT NOT NULL CHECK (mode IN ('computer', 'study', 'developer')),
            goal            TEXT NOT NULL,
            status          TEXT NOT NULL CHECK (status IN ('queued', 'running', 'paused', 'awaiting_approval', 'completed', 'partially_completed', 'blocked', 'stopped', 'failed')),
            created_at      INTEGER NOT NULL,
            completed_at    INTEGER
          );

          CREATE TABLE IF NOT EXISTS task_steps (
            id              TEXT PRIMARY KEY,
            task_id         TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
            step_index      INTEGER NOT NULL,
            action_summary  TEXT NOT NULL,
            approval_state  TEXT NOT NULL CHECK (approval_state IN ('auto', 'approved', 'denied', 'not_required')),
            outcome         TEXT NOT NULL CHECK (outcome IN ('ok', 'blocked', 'error')),
            created_at      INTEGER NOT NULL
          );

          CREATE TABLE IF NOT EXISTS settings (
            key             TEXT PRIMARY KEY,
            value_json      TEXT NOT NULL,
            updated_at      INTEGER NOT NULL
          );

          CREATE TABLE IF NOT EXISTS memory_entries (
            id              TEXT PRIMARY KEY,
            scope           TEXT NOT NULL CHECK (scope IN ('global', 'study', 'developer')),
            content         TEXT NOT NULL,
            source_conv_id  TEXT REFERENCES conversations(id) ON DELETE SET NULL,
            user_approved   INTEGER NOT NULL DEFAULT 1 CHECK (user_approved = 1),
            created_at      INTEGER NOT NULL,
            updated_at      INTEGER NOT NULL
          );

          CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client_req
            ON messages(conversation_id, role, client_request_id)
            WHERE client_request_id IS NOT NULL;
          CREATE INDEX IF NOT EXISTS idx_messages_conv_time
            ON messages(conversation_id, created_at);
          CREATE INDEX IF NOT EXISTS idx_tasks_status
            ON tasks(status, created_at);
          CREATE INDEX IF NOT EXISTS idx_memory_scope
            ON memory_entries(scope, updated_at);
        `);
        this.db.exec(`PRAGMA user_version = 1;`);
        this.db.exec("COMMIT;");
        version = 1;
      } catch (error) {
        try {
          this.db.exec("ROLLBACK;");
        } catch {}
        throw error;
      }
    }
    if (version < 2) {
      this.db.exec("PRAGMA foreign_keys = OFF;");
      this.db.exec("BEGIN;");
      try {
        this.db.exec(`
          CREATE TABLE tasks_v2 (
            id              TEXT PRIMARY KEY,
            conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
            mode            TEXT NOT NULL CHECK (mode IN ('computer', 'study', 'developer')),
            goal            TEXT NOT NULL,
            status          TEXT NOT NULL CHECK (status IN ('queued', 'running', 'paused', 'awaiting_approval', 'completed', 'partially_completed', 'blocked', 'stopped', 'failed')),
            created_at      INTEGER NOT NULL,
            completed_at    INTEGER
          );
          INSERT INTO tasks_v2 SELECT id, conversation_id, mode, goal, status, created_at, completed_at FROM tasks;
          DROP TABLE tasks;
          ALTER TABLE tasks_v2 RENAME TO tasks;
          CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, created_at);
          PRAGMA user_version = ${SCHEMA_VERSION};
        `);
        this.db.exec("COMMIT;");
        version = SCHEMA_VERSION;
      } catch (error) {
        try {
          this.db.exec("ROLLBACK;");
        } catch {}
        throw error;
      } finally {
        this.db.exec("PRAGMA foreign_keys = ON;");
      }
    }
  }

  #prepareStatements() {
    this.stmts = {
      insertConv: this.db.prepare(
        `INSERT INTO conversations (id, title, mode, model_name, workspace_path, archived, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
      ),
      updateConvTitle: this.db.prepare(
        `UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?`,
      ),
      touchConv: this.db.prepare(
        `UPDATE conversations SET updated_at = ?, model_name = COALESCE(?, model_name) WHERE id = ?`,
      ),
      listConvs: this.db.prepare(
        `SELECT id, title, mode, model_name AS modelName, workspace_path AS workspacePath, archived, created_at AS createdAt, updated_at AS updatedAt
         FROM conversations
         WHERE archived = 0
         ORDER BY updated_at DESC
         LIMIT ?`,
      ),
      getConv: this.db.prepare(
        `SELECT id, title, mode, model_name AS modelName, workspace_path AS workspacePath, archived, created_at AS createdAt, updated_at AS updatedAt
         FROM conversations WHERE id = ?`,
      ),
      deleteConv: this.db.prepare(`DELETE FROM conversations WHERE id = ?`),
      insertMsg: this.db.prepare(
        `INSERT INTO messages (id, conversation_id, role, content, model_name, status, token_count, latency_ms, client_request_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ),
      findMsgByReq: this.db.prepare(
        `SELECT id, conversation_id AS conversationId, role, content, model_name AS modelName, status, token_count AS tokenCount, latency_ms AS latencyMs, client_request_id AS clientRequestId, created_at AS createdAt
         FROM messages WHERE conversation_id = ? AND role = ? AND client_request_id = ?`,
      ),
      getMsg: this.db.prepare(
        `SELECT id, conversation_id AS conversationId, role, content, model_name AS modelName, status, token_count AS tokenCount, latency_ms AS latencyMs, client_request_id AS clientRequestId, created_at AS createdAt
         FROM messages WHERE id = ?`,
      ),
      updateMsg: this.db.prepare(
        `UPDATE messages
         SET content = ?, status = ?, token_count = COALESCE(?, token_count), latency_ms = COALESCE(?, latency_ms)
         WHERE id = ?`,
      ),
      listMsgs: this.db.prepare(
        `SELECT id, conversation_id AS conversationId, role, content, model_name AS modelName, status, token_count AS tokenCount, latency_ms AS latencyMs, client_request_id AS clientRequestId, created_at AS createdAt
         FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC`,
      ),
      insertTask: this.db.prepare(
        `INSERT INTO tasks (id, conversation_id, mode, goal, status, created_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ),
      updateTaskStatus: this.db.prepare(
        `UPDATE tasks SET status = ?, completed_at = COALESCE(?, completed_at) WHERE id = ?`,
      ),
      listTasks: this.db.prepare(
        `SELECT id, conversation_id AS conversationId, mode, goal, status, created_at AS createdAt, completed_at AS completedAt
         FROM tasks ORDER BY created_at DESC LIMIT ?`,
      ),
      insertStep: this.db.prepare(
        `INSERT INTO task_steps (id, task_id, step_index, action_summary, approval_state, outcome, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ),
      upsertSetting: this.db.prepare(
        `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      ),
      getSetting: this.db.prepare(
        `SELECT value_json AS valueJson FROM settings WHERE key = ?`,
      ),
      insertMemory: this.db.prepare(
        `INSERT INTO memory_entries (id, scope, content, source_conv_id, user_approved, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
      ),
      listMemory: this.db.prepare(
        `SELECT id, scope, content, source_conv_id AS sourceConvId, user_approved AS userApproved, created_at AS createdAt, updated_at AS updatedAt
         FROM memory_entries ORDER BY updated_at DESC LIMIT ?`,
      ),
      listMemoryByScope: this.db.prepare(
        `SELECT id, scope, content, source_conv_id AS sourceConvId, user_approved AS userApproved, created_at AS createdAt, updated_at AS updatedAt
         FROM memory_entries WHERE scope = ? ORDER BY updated_at DESC LIMIT ?`,
      ),
      deleteMemory: this.db.prepare(`DELETE FROM memory_entries WHERE id = ?`),
    };
  }

  #assertOpen() {
    if (this.closed) throw Error("SQLite store is closed.");
  }

  checkIntegrity() {
    if (this.closed) return false;
    try {
      const row = this.db.prepare("PRAGMA quick_check").get();
      return row?.quick_check === "ok";
    } catch {
      return false;
    }
  }

  getSchemaVersion() {
    this.#assertOpen();
    return Number(
      this.db.prepare("PRAGMA user_version").get()?.user_version || 0,
    );
  }

  createConversation({
    id,
    title = "New conversation",
    mode = "home",
    modelName = null,
    workspacePath = null,
  } = {}) {
    this.#assertOpen();
    const convId = id || makeId("conv");
    const now = Date.now();
    const cleanTitle =
      String(title || "New conversation")
        .trim()
        .slice(0, 120) || "New conversation";
    this.stmts.insertConv.run(
      convId,
      cleanTitle,
      mode,
      modelName,
      workspacePath,
      now,
      now,
    );
    return this.getConversation(convId);
  }

  listConversations(limit = 50) {
    this.#assertOpen();
    return this.stmts.listConvs.all(limit);
  }

  getConversation(id) {
    this.#assertOpen();
    const conv = this.stmts.getConv.get(id);
    if (!conv) return null;
    conv.messages = this.stmts.listMsgs.all(id);
    return conv;
  }

  updateConversationTitle(id, title) {
    this.#assertOpen();
    const clean = String(title || "")
      .trim()
      .slice(0, 120);
    if (!clean) return;
    this.stmts.updateConvTitle.run(clean, Date.now(), id);
  }

  deleteConversation(id) {
    this.#assertOpen();
    this.stmts.deleteConv.run(id);
  }

  addMessage({
    id,
    conversationId,
    role,
    content,
    modelName = null,
    status = "complete",
    tokenCount = null,
    latencyMs = null,
    clientRequestId = null,
  }) {
    this.#assertOpen();
    if (!conversationId) throw Error("conversationId is required.");
    if (clientRequestId) {
      const existing = this.stmts.findMsgByReq.get(
        conversationId,
        role,
        clientRequestId,
      );
      if (existing) return existing;
    }
    const msgId = id || makeId("msg");
    const now = Date.now();
    this.stmts.insertMsg.run(
      msgId,
      conversationId,
      role,
      String(content ?? ""),
      modelName,
      status,
      tokenCount,
      latencyMs,
      clientRequestId,
      now,
    );
    this.stmts.touchConv.run(now, modelName, conversationId);
    return this.stmts.getMsg.get(msgId);
  }

  updateMessage(
    id,
    { content, status = "complete", tokenCount = null, latencyMs = null },
  ) {
    this.#assertOpen();
    this.stmts.updateMsg.run(
      String(content ?? ""),
      status,
      tokenCount,
      latencyMs,
      id,
    );
    return this.stmts.getMsg.get(id);
  }

  createTask({
    id,
    conversationId = null,
    mode = "computer",
    goal,
    status = "queued",
  }) {
    this.#assertOpen();
    const taskId = id || makeId("task");
    const now = Date.now();
    const completedAt = ["completed", "stopped", "failed"].includes(status)
      ? now
      : null;
    this.stmts.insertTask.run(
      taskId,
      conversationId,
      mode,
      String(goal || ""),
      status,
      now,
      completedAt,
    );
    return taskId;
  }

  updateTaskStatus(id, status) {
    this.#assertOpen();
    const completedAt = [
      "completed",
      "partially_completed",
      "blocked",
      "stopped",
      "failed",
    ].includes(status)
      ? Date.now()
      : null;
    this.stmts.updateTaskStatus.run(status, completedAt, id);
  }

  addTaskStep({
    id,
    taskId,
    stepIndex,
    actionSummary,
    approvalState = "not_required",
    outcome = "ok",
  }) {
    this.#assertOpen();
    const stepId = id || makeId("step");
    this.stmts.insertStep.run(
      stepId,
      taskId,
      stepIndex,
      actionSummary,
      approvalState,
      outcome,
      Date.now(),
    );
    return stepId;
  }

  listTasks(limit = 50) {
    this.#assertOpen();
    return this.stmts.listTasks.all(limit);
  }

  getSetting(key, fallback = null, { strict = false } = {}) {
    this.#assertOpen();
    const row = this.stmts.getSetting.get(key);
    if (!row) return fallback;
    try {
      return JSON.parse(row.valueJson);
    } catch (error) {
      if (strict) throw error;
      return fallback;
    }
  }

  setSetting(key, value) {
    this.#assertOpen();
    this.stmts.upsertSetting.run(key, JSON.stringify(value), Date.now());
  }

  withDurableSettings(operation) {
    this.#assertOpen();
    if (!this.integrityOk || !path.isAbsolute(this.dbPath))
      throw Error("Blocked: durable attempt storage unavailable");
    const previous = this.db.prepare("PRAGMA synchronous").get().synchronous;
    try {
      this.db.exec("PRAGMA synchronous = FULL");
      if (this.db.prepare("PRAGMA synchronous").get().synchronous !== 2)
        throw Error("Blocked: durable attempt storage unavailable");
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const result = operation();
        this.db.exec("COMMIT");
        return result;
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
    } finally {
      this.db.exec(`PRAGMA synchronous = ${previous}`);
    }
  }

  saveApprovedMemory({
    id,
    scope = "global",
    content,
    sourceConvId = null,
    approved = false,
  }) {
    this.#assertOpen();
    if (approved !== true) {
      throw Error("Memory cannot be stored without explicit user approval.");
    }
    if (this.secureInputActive?.()) {
      throw Error(
        "Memory storage is blocked while macOS Secure Input is active.",
      );
    }
    const clean = typeof content === "string" ? content.trim() : "";
    if (!clean) throw Error("Memory content cannot be empty.");
    if (containsSensitiveInfo(clean)) {
      throw Error(
        "Refused to store sensitive credentials, OTPs, keys, card numbers, or screenshots in long-term memory.",
      );
    }
    const entryId = id || makeId("mem");
    const now = Date.now();
    this.stmts.insertMemory.run(
      entryId,
      scope,
      clean.slice(0, 1000),
      sourceConvId,
      now,
      now,
    );
    return {
      id: entryId,
      scope,
      content: clean.slice(0, 1000),
      sourceConvId,
      userApproved: 1,
      createdAt: now,
      updatedAt: now,
    };
  }

  listMemories(scope = null, limit = 100) {
    this.#assertOpen();
    return scope
      ? this.stmts.listMemoryByScope.all(scope, limit)
      : this.stmts.listMemory.all(limit);
  }

  deleteMemory(id) {
    this.#assertOpen();
    this.stmts.deleteMemory.run(id);
  }

  getStorageStats() {
    let dbBytes = 0;
    if (this.dbPath !== ":memory:") {
      for (const suffix of ["", "-wal", "-shm"]) {
        try {
          dbBytes += fs.statSync(this.dbPath + suffix).size;
        } catch {}
      }
    }
    return {
      dbPath: this.dbPath,
      dbBytes,
      schemaVersion: this.closed ? SCHEMA_VERSION : this.getSchemaVersion(),
      integrityOk: this.integrityOk,
    };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.db.close();
    } catch {}
  }
}

module.exports = { VexStore, containsSensitiveInfo, SCHEMA_VERSION };
