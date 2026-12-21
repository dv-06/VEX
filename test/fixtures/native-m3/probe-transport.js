// One-shot qualification probes produce one diagnostic JSON record.
// Completion tracks the owned child's close event, including cancellation.
function collectProbe(
  child,
  signal,
  { canonical = false, request, onProgress } = {},
) {
  return new Promise((resolve) => {
    const chunks = [];
    let bytes = 0;
    let refused = false;
    let requestWritten = request === undefined;
    const progress = (phase) => onProgress?.(phase);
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

    const onData = (chunk) => {
      if (refused) return;
      const buffer = Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > 4096) return refuse();
      chunks.push(buffer);
      progress(
        Buffer.concat(chunks).includes(0x0a)
          ? "waiting-for-helper-close"
          : "helper-response-received",
      );
    };
    child.once("error", refuse);
    child.stdout.on("error", refuse);
    child.stdout.on("data", onData);
    child.once("close", (code) => {
      progress("helper-closed");
      signal.removeEventListener("abort", refuse);
      child.off("error", refuse);
      child.stdout.off("error", refuse).off("data", onData);
      if (request !== undefined) child.stdin?.off("error", refuse);
      if (refused || signal.aborted || code !== 0 || !requestWritten)
        return resolve(null);
      try {
        const output = new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(Buffer.concat(chunks));
        if (
          !output.endsWith("\n") ||
          output.indexOf("\n") !== output.length - 1
        )
          return resolve(null);
        const frame = output.slice(0, -1);
        const evidence = JSON.parse(frame);
        if (canonical && JSON.stringify(evidence) !== frame)
          return resolve(null);
        resolve(
          evidence && typeof evidence === "object" && !Array.isArray(evidence)
            ? evidence
            : null,
        );
      } catch {
        resolve(null);
      }
    });
    signal.addEventListener("abort", refuse, { once: true });
    if (request !== undefined) child.stdin?.on("error", refuse);
    if (signal.aborted) refuse();
    if (request !== undefined && !refused) {
      if (
        !Buffer.isBuffer(request) ||
        request.length === 0 ||
        request.length > 4096 ||
        typeof child.stdin?.end !== "function"
      )
        return refuse();
      progress("writing-request");
      try {
        child.stdin.end(request, (error) => {
          if (error) refuse();
          else {
            requestWritten = true;
            progress("waiting-for-helper-response");
          }
        });
      } catch {
        refuse();
      }
    }
  });
}

module.exports = { collectProbe };
