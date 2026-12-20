const path = require("node:path");
const os = require("node:os");
const { validateUrl, isSensitiveSecretPath } = require("./action-schema");

const definitions = Object.freeze([
  Object.freeze({
    id: "navigate",
    version: 1,
    description: "Navigate to an explicit URL",
    input: ["url"],
    output: "verified_url",
    capability: "browser",
    effect: "navigation",
    precondition: "managed browser scope",
    postcondition: "fresh exact URL",
  }),
  Object.freeze({
    id: "select",
    version: 1,
    description: "Select a named option",
    input: ["control", "option"],
    output: "verified_option",
    capability: "browser",
    effect: "selection",
    precondition: "one enabled scoped HTML select and option",
    postcondition: "fresh exact selected option",
  }),
  Object.freeze({
    id: "list",
    version: 1,
    description: "List Downloads files",
    input: [],
    output: "file_entries",
    capability: "filesystem",
    effect: "read_only",
    precondition: "physical Downloads directory in home",
    postcondition: "bounded directory entries",
  }),
]);
const policy = Object.freeze({
  platforms: Object.freeze(["darwin", "win32"]),
  timeoutMs: 15000,
  approval: "existing controller policy",
  cancellation: "controller signal",
  recovery: "journal review, no automatic retry",
});

function isSkillCommand(goal) {
  return typeof goal === "string" && /^skill(?:\s|$)/i.test(goal.trim());
}

function prepareSkill(goal, platform) {
  const [, id, payload] =
    /^skill\s+(\w+)(?:\s+(.+))?$/i.exec(goal.trim()) || [];
  const definition = definitions.find(
    (entry) => entry.id === id?.toLowerCase(),
  );
  if (!definition || !policy.platforms.includes(platform))
    throw Error("Blocked: unknown skill or unsupported platform.");
  let parameters = {};
  if (definition.id === "navigate") {
    if (!/^https?:\/\/[^\s]+$/i.test(payload || "") || !URL.canParse(payload))
      throw Error("Blocked: an explicit HTTP(S) URL is required.");
    const url = new URL(validateUrl(payload));
    if (url.username || url.password)
      throw Error("Blocked: URL contains credentials.");
    parameters = { url: url.href };
  } else if (definition.id === "select") {
    try {
      parameters = JSON.parse(payload);
    } catch {
      parameters = null;
    }
    if (
      !parameters ||
      Object.keys(parameters).length !== 2 ||
      !definition.input.every(
        (key) =>
          typeof parameters[key] === "string" &&
          parameters[key].trim() === parameters[key] &&
          parameters[key].length > 0 &&
          parameters[key].length <= 160,
      )
    )
      throw Error(
        'Blocked: use skill select {"control":"Label","option":"Choice"}.',
      );
  } else if (payload?.toLowerCase() !== "downloads") {
    throw Error("Blocked: only skill list Downloads is supported.");
  }
  return { ...definition, ...policy, parameters };
}

function skillStep(skill, snapshot) {
  if (skill.id === "list") return { action: "list_directory", args: {} };
  if (
    !Number.isSafeInteger(snapshot?.snapshotId) ||
    !snapshot.activeTargetId ||
    !snapshot.browserPid ||
    !snapshot.frameId ||
    !snapshot.loaderId ||
    snapshot.captchaDetected
  )
    throw Error("Blocked: current managed browser scope is unavailable.");
  if (skill.id === "navigate")
    return { action: "navigate", args: skill.parameters };
  const targets = snapshot.elements.filter(
    (item) => item.name === skill.parameters.control,
  );
  const [target] = targets;
  const options = target?.options?.filter(
    (option) => option.label === skill.parameters.option,
  );
  if (
    targets.length !== 1 ||
    target.tag !== "select" ||
    !target.visible ||
    target.disabled ||
    target.snapshotId !== snapshot.snapshotId ||
    options?.length !== 1 ||
    options[0].disabled
  )
    throw Error(
      "Blocked: dropdown or option is stale, unavailable or ambiguous.",
    );
  return {
    action: "select_option",
    args: { ref: target.ref, option: skill.parameters.option },
  };
}

async function listDownloads(fs, signal, home = os.homedir()) {
  signal.throwIfAborted();
  const physicalHome = await fs.realpath(home);
  const root = path.join(physicalHome, "Downloads");
  const before = await fs.lstat(root);
  if (
    !before.isDirectory() ||
    before.isSymbolicLink() ||
    (await fs.realpath(root)) !== root
  )
    throw Error("Blocked: Downloads must be a physical directory.");
  const directory = await fs.opendir(root);
  const entries = [];
  let scanned = 0;
  try {
    while (scanned < 500 && entries.length < 100) {
      signal.throwIfAborted();
      const entry = await directory.read();
      if (!entry) break;
      scanned++;
      if (
        entry.isFile() &&
        !entry.name.startsWith(".") &&
        !isSensitiveSecretPath(path.join(root, entry.name))
      )
        entries.push({ name: entry.name, type: "file" });
    }
    const after = await fs.lstat(root);
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      (await fs.realpath(root)) !== root
    )
      throw Error("Blocked: Downloads scope changed during listing.");
    signal.throwIfAborted();
    return { entries, truncated: scanned === 500 || entries.length === 100 };
  } finally {
    await directory.close();
  }
}

module.exports = {
  definitions,
  isSkillCommand,
  prepareSkill,
  skillStep,
  listDownloads,
};
