// One-shot qualification probes produce one diagnostic JSON record.
// Completion tracks the owned child's close event, including cancellation.
function collectProbe(child, signal) {
  return new Promise((resolve) => {
    const chunks = [];
    let bytes = 0;
    let refused = false;
    const refuse = () => {
      if (refused) return;
      refused = true;
      chunks.length = 0;
      if (child.exitCode === null) {
        try {
          child.kill();
        } catch {
          // Drainage still requires close.
        }
      }
    };

    child.once("error", refuse);
    child.stdout.on("error", refuse);
    child.stdout.on("data", (chunk) => {
      if (refused) return;
      const buffer = Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > 4096) return refuse();
      chunks.push(buffer);
    });
    child.once("close", (code) => {
      signal.removeEventListener("abort", refuse);
      if (refused || signal.aborted || code !== 0) return resolve(null);
      const output = Buffer.concat(chunks).toString("utf8");
      if (!output.endsWith("\n") || output.indexOf("\n") !== output.length - 1)
        return resolve(null);
      try {
        const evidence = JSON.parse(output.slice(0, -1));
        resolve(evidence && typeof evidence === "object" && !Array.isArray(evidence)
          ? evidence
          : null);
      } catch {
        resolve(null);
      }
    });
    signal.addEventListener("abort", refuse, { once: true });
    if (signal.aborted) refuse();
  });
}

module.exports = { collectProbe };
