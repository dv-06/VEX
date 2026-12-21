const { Worker } = require("node:worker_threads");

function macAdapter(
  startWorker = (file, options) => new Worker(file, options),
) {
  let worker;
  function close() {
    const old = worker;
    if (!old) return;
    worker = null;
    try {
      old.postMessage({ method: "close" });
    } catch {
      // Still request termination if the message cannot be queued.
    }
    const timeout = setTimeout(() => {
      old.terminate().catch(() => {
        // Keep the observation blocked until the worker actually exits.
      });
    }, 500);
    timeout.unref();
    old.once("exit", () => clearTimeout(timeout));
  }
  function invoke(method, { signal, check, awaitDrain, ...target }) {
    if (signal.aborted || (!worker && !["snapshot", "focus"].includes(method)))
      return null;
    if (!worker) {
      worker = startWorker(require.resolve("./worker"), {
        env: {},
        stdout: true,
        stderr: true,
      });
      const created = worker;
      const reset = () => {
        if (created === worker) worker = null;
      };
      worker.on("error", reset).once("exit", reset);
    }
    const current = worker;
    const aborted = new Int32Array(new SharedArrayBuffer(4));
    return new Promise((resolve) => {
      const finish = (value) => {
        current.off("message", finish).off("error", abort).off("exit", exit);
        signal.removeEventListener("abort", abort);
        resolve(value);
      };
      const abort = () => {
        Atomics.store(aborted, 0, 1);
        if (current === worker) close();
        if (awaitDrain) current.off("message", finish);
        else finish(null);
      };
      signal.addEventListener("abort", abort, { once: true });
      const exit = () => finish(null);
      current.once("message", finish).once("error", abort).once("exit", exit);
      try {
        current.postMessage({ method, target, aborted });
      } catch {
        abort();
      }
    });
  }
  return {
    close,
    snapshot: (options) => invoke("snapshot", options),
    focus: (options) => invoke("focus", options),
    matches: (options) => invoke("matches", options),
    press: (options) => invoke("press", options),
  };
}

// Exactly one operation can access the active snapshot. A timeout invalidates
// subsequent targeting. Never replay input if the outcome is uncertain.
class Access {
  constructor(adapter, limit, { canDrainObservation = false } = {}) {
    this.adapter = adapter;
    this.limit = limit;
    this.canDrainObservation = canDrainObservation;
    this.pendingMethod = null;
  }
  supports(method) {
    return typeof this.adapter?.[method] === "function";
  }
  close() {
    this.pending?.abort();
    this.adapter?.close?.();
  }
  // The controller can stop waiting while the adapter is still cancelling.
  // Refuse native work until the adapter confirms that observation has ended.
  get observing() {
    return this.observation !== undefined;
  }
  observe(method, target, signal) {
    if (!this.canDrainObservation || !["snapshot", "matches"].includes(method))
      return Promise.resolve(null);
    return this.run(method, { ...target, signal }, true);
  }
  observeFixture(signal) {
    // Generic snapshots cannot attest the dedicated fixture's identity.
    if (!this.canDrainObservation) return Promise.resolve(null);
    return this.run("fixtureSnapshot", { signal }, true);
  }
  async run(method, target = {}, observe = false) {
    if (
      !this.adapter?.[method] ||
      target.signal?.aborted ||
      this.observing ||
      (this.pending &&
        (observe || method !== "snapshot" || this.pendingMethod === "press"))
    )
      return null;
    this.pending?.abort();
    const controller = (this.pending = new AbortController());
    this.pendingMethod = method;
    if (observe) this.observation = controller;
    const signal = target.signal
      ? AbortSignal.any([target.signal, controller.signal])
      : controller.signal;
    const timer = setTimeout(
      () => controller.abort(),
      this.limit ??
        (["snapshot", "focus", "fixtureSnapshot"].includes(method) ? 310 : 520),
    );
    try {
      const result = await this.adapter[method]({
        ...target,
        signal,
        ...((observe || method === "press") && { awaitDrain: true }),
      });
      return signal.aborted ? null : result;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      if (this.pending === controller) {
        this.pending = null;
        this.pendingMethod = null;
      }
      if (observe) this.observation = undefined;
    }
  }
}

function platformAccess() {
  switch (process.platform) {
    case "darwin":
      return new Access(macAdapter(), undefined, { canDrainObservation: true });
    case "win32":
      return new Access(require("./windows"), 2000, {
        canDrainObservation: true,
      });
    case "linux":
      return new Access(require("./linux"), 900);
    default:
      return new Access(null);
  }
}
module.exports = { Access, macAdapter, platformAccess };
