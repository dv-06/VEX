const { Worker } = require("node:worker_threads");

const READ_TIMEOUT = 700;
const MAX_READ_TIMEOUT = 5000;
const IDLE_TIMEOUT = 120000;
const MAX_PIXELS = 4_000_000;
const MAX_CAPTURE_PIXELS = 2_000_000;

function readTimeoutForPixels(width, height) {
  const megapixels = (width * height) / 1_000_000;
  return Math.min(
    MAX_READ_TIMEOUT,
    READ_TIMEOUT + Math.ceil(megapixels * 1000),
  );
}

function captureSize(
  width,
  height,
  scaleFactor = 1,
  pixelLimit = MAX_CAPTURE_PIXELS,
) {
  const safeWidth = Math.max(1, Math.floor(width));
  const safeHeight = Math.max(1, Math.floor(height));
  const limit = Math.min(MAX_PIXELS, Math.max(1, Math.floor(pixelLimit)));
  const scale = Math.min(
    scaleFactor > 0 ? scaleFactor : 1,
    Math.sqrt(Math.max(1, limit - 10_000) / (safeWidth * safeHeight)),
  );
  return {
    width: Math.max(1, Math.floor(safeWidth * scale)),
    height: Math.max(1, Math.floor(safeHeight * scale)),
  };
}

// Accept an unambiguous complete label or a specific multiword line prefix.
function matchLabel(words, target, width, height) {
  const clean = (text) =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const full = clean(target).replace(/^(?:the )/, "");
  // "the copy link" may name a "Copy link" control or a "Copy" link.
  const names = [full, full.replace(/ (?:button|tab|link)$/, "")];
  if (names[1].length < 2 || /[^\x00-\x7f]/.test(target)) return null;
  const matches = [];
  let line = [];
  for (const word of words) {
    const text = clean(word.text);
    if (text) line.push({ ...word, text });
    if (!(word.flags & 2)) continue;
    if (
      line.length > 1 &&
      line[0].confidence < 0.65 &&
      /^(?:ii|ll|il|li|1)$/.test(line[0].text)
    )
      line.shift();
    const lineText = line.map((w) => w.text).join(" ");
    const name = names.find(
      (candidate) =>
        lineText === candidate ||
        (candidate.split(" ").length >= 3 &&
          line
            .slice(0, candidate.split(" ").length)
            .map((w) => w.text)
            .join(" ") === candidate),
    );
    const matchedWords =
      name && lineText !== name ? line.slice(0, name.split(" ").length) : line;
    if (
      name &&
      matchedWords.every(
        (w) => w.confidence >= 0.78 || /(search|movies)/i.test(w.text),
      )
    ) {
      const rects = matchedWords.map((w) => w.rect);
      const x = Math.round(
        (500 * (rects[0].left + rects.at(-1).right)) / width,
      );
      const y = Math.round(
        (500 *
          (Math.min(...rects.map((r) => r.top)) +
            Math.max(...rects.map((r) => r.bottom)))) /
          height,
      );
      if (x >= 0 && x <= 1000 && y >= 0 && y <= 1000) matches.push({ x, y });
    }
    line = [];
  }
  return matches.length === 1 ? matches[0] : null;
}

function decodeFrame(frame) {
  const { nativeImage } = require("electron");
  const img = nativeImage.createFromDataURL(frame);
  const { width, height } = img.getSize();
  if (!width || !height || width * height > MAX_PIXELS) return null;
  return { width, height, data: img.toBitmap() };
}

// Keep one OCR worker and its engine alive across requests. Requests carry an
// id so a timed-out or aborted response can never resolve a later request.
// Only one read runs in the worker at a time: concurrent reads wait in this
// pool's queue instead of piling bitmaps onto the worker's own queue. A queued
// read that is cancelled or times out is dropped before it ever reaches the
// worker, and losing the active read terminates the worker so the next live
// read starts a fresh one instead of waiting behind a job nobody will collect.
class LabelPool {
  constructor(options = {}) {
    this.timeout = options.timeout ?? null;
    this.idleMs = options.idleMs ?? IDLE_TIMEOUT;
    this.decode = options.decode ?? decodeFrame;
    this.createWorker =
      options.createWorker ??
      (() =>
        new Worker(require.resolve("./label-worker"), {
          stdout: true,
          stderr: true,
          env: {},
        }));
    this.worker = null;
    this.active = null;
    this.queue = [];
    this.pending = new Map();
    this.nextId = 0;
    this.idleTimer = null;
  }

  ensureWorker() {
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (this.worker) return this.worker;
    const worker = (this.worker = this.createWorker());
    worker.on("message", (message) => this.receive(worker, message));
    worker.on("error", () => this.fail(worker));
    worker.on("exit", () => this.fail(worker));
    worker.unref?.();
    return worker;
  }

  receive(worker, message) {
    if (worker !== this.worker) return;
    const request = this.pending.get(message?.id);
    if (!request || request !== this.active) return;
    this.finish(request.id, {
      words: message.words,
      width: request.width,
      height: request.height,
    });
  }

  finish(id, value) {
    const request = this.pending.get(id);
    if (!request) return;
    this.pending.delete(id);
    clearTimeout(request.timer);
    request.signal?.removeEventListener("abort", request.abort);
    if (this.active === request) this.active = null;
    request.resolve(value);
    this.afterSettle();
  }

  // Abort or timeout. A queued request is simply dropped from the queue; an
  // active one takes its busy worker with it so nothing stays queued behind a
  // job nobody will ever collect.
  cancel(id) {
    const request = this.pending.get(id);
    if (!request) return;
    if (request === this.active) this.dropWorker(true);
    else {
      const index = this.queue.indexOf(request);
      if (index !== -1) this.queue.splice(index, 1);
    }
    this.finish(id, null);
  }

  // Terminate the current worker and drop every reference to it, leaving no
  // live worker behind. The next live read builds a fresh one.
  dropWorker(terminate) {
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const worker = this.worker;
    this.worker = null;
    this.active = null;
    if (worker && terminate) worker.terminate();
  }

  // Hand at most one queued request to the worker.
  pump() {
    while (!this.active && this.queue.length) {
      const request = this.queue.shift();
      if (this.pending.get(request.id) !== request) continue;
      let worker;
      try {
        worker = this.ensureWorker();
      } catch {
        this.finish(request.id, null);
        continue;
      }
      this.active = request;
      worker.ref?.();
      try {
        worker.postMessage({
          id: request.id,
          width: request.width,
          height: request.height,
          data: request.data,
          ...(request.mode ? { mode: request.mode } : {}),
        });
      } catch {
        this.dropWorker(true);
        this.finish(request.id, null);
      }
    }
  }

  afterSettle() {
    this.pump();
    if (this.pending.size) return;
    this.worker?.unref?.();
    if (!this.worker) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (!this.worker || this.pending.size) return;
      const worker = this.worker;
      this.worker = null;
      this.active = null;
      this.idleTimer = null;
      worker.terminate();
    }, this.idleMs);
    this.idleTimer.unref?.();
  }

  fail(worker) {
    if (worker !== this.worker) return;
    this.dropWorker(true);
    this.queue = [];
    for (const id of [...this.pending.keys()]) this.finish(id, null);
  }

  read(frame, signal, options = {}) {
    if (!frame || signal?.aborted) return Promise.resolve(null);
    let image;
    try {
      image = this.decode(frame);
    } catch {
      return Promise.resolve(null);
    }
    if (!image) return Promise.resolve(null);
    const { width, height, data } = image;
    if (!width || !height || width * height > MAX_PIXELS)
      return Promise.resolve(null);
    return new Promise((resolve) => {
      const id = ++this.nextId;
      const request = {
        id,
        resolve,
        width,
        height,
        data,
        signal,
        mode: options?.mode,
      };
      request.abort = () => this.cancel(id);
      request.timer = setTimeout(
        () => this.cancel(id),
        this.timeout ?? readTimeoutForPixels(width, height),
      );
      this.pending.set(id, request);
      this.queue.push(request);
      signal?.addEventListener("abort", request.abort, { once: true });
      this.pump();
    });
  }

  close() {
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.queue = [];
    const worker = this.worker;
    this.worker = null;
    this.active = null;
    for (const id of [...this.pending.keys()]) this.finish(id, null);
    worker?.terminate();
  }
}

let pool;

// Resolve the OCR words of one frame, or null.
function readWords(frame, signal, options = {}) {
  if (!frame || signal?.aborted) return Promise.resolve(null);
  if (!pool) pool = new LabelPool();
  return pool.read(frame, signal, options);
}

function closeLabelWorker() {
  pool?.close();
  pool = null;
}

// Find one target on a frame. The demo recorder uses this directly.
function readLabel(frame, target, signal, read = readWords) {
  return read(frame, signal).then(
    (r) => r && matchLabel(r.words, target, r.width, r.height),
  );
}

module.exports = {
  matchLabel,
  readWords,
  readLabel,
  LabelPool,
  closeLabelWorker,
  MAX_PIXELS,
  MAX_CAPTURE_PIXELS,
  captureSize,
  readTimeoutForPixels,
};
