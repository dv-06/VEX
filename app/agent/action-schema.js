const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { normalizeShortcut } = require("../commands");

const MAX_PLAN_STEPS = 16;
const ALLOWED_ACTIONS = [
  "open_application",
  "focus_application",
  "capture_screen",
  "inspect_window",
  "click",
  "click_optional",
  "type_text",
  "press_key",
  "scroll",
  "wait",
  "read_accessibility",
  "find_text",
  "verify_milestone",
  "open_url",
  "navigate",
  "find_element",
  "read_visible_text",
  "click_element",
  "select_option",
  "enter_text",
  "wait_for_state",
  "verify_state",
  "list_directory",
  "read_file",
  "open_file",
  "request_approval",
  "complete_task",
];

const CHORD_ONLY =
  /^(?:(?:primary|ctrl|alt|shift|meta)\s*\+\s*){0,4}(?:[a-z0-9,./=[\]-]|space|enter|tab|escape|backspace|delete|home|end|left|right|up|down|pageup|pagedown|clear|[=+*\/-])$/i;

const KNOWN_MAC_APPS = {
  brave: "Brave Browser",
  "brave browser": "Brave Browser",
  calculator: "Calculator",
  whatsapp: "WhatsApp",
  safari: "Safari",
  chrome: "Google Chrome",
  "google chrome": "Google Chrome",
  finder: "Finder",
  notes: "Notes",
  settings: "System Settings",
  "system settings": "System Settings",
  "system preferences": "System Settings",
  calendar: "Calendar",
  mail: "Mail",
  preview: "Preview",
  vscode: "Visual Studio Code",
  "vs code": "Visual Studio Code",
  "visual studio code": "Visual Studio Code",
  code: "Visual Studio Code",
  cursor: "Cursor",
  xcode: "Xcode",
  textedit: "TextEdit",
  slack: "Slack",
  spotify: "Spotify",
  music: "Music",
  messages: "Messages",
};

const READABLE_TEXT_EXTS = new Set([
  ".txt",
  ".md",
  ".json",
  ".js",
  ".cjs",
  ".mjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".py",
  ".html",
  ".css",
  ".csv",
  ".log",
  ".yml",
  ".yaml",
]);

const SENSITIVE_KEYWORDS_RE =
  /\b(?:pay(?:ment)?|proceed\s*to\s*pay|checkout|purchase|complete\s+purchase|buy\s+now|place\s+order|confirm\s+booking|make\s*payment|authorize\s*payment|delete|erase|remove|format\s+(?:disk|drive|volume|partition|usb)|uninstall|overwrite|password|passcode|otp|pin\b|cvv|upi|card\s+number|bank(?:ing)?|submit\s+order)\b/i;

const FORBIDDEN_PATH_SEGMENTS = [
  "/.ssh",
  "/.gnupg",
  "/.aws",
  "/.kube",
  "/Library/Keychains",
  "/Library/Application Support/BraveSoftware",
  "/Library/Application Support/Google/Chrome",
  "/etc/",
  "/private/etc",
  "/System",
];

function isSensitiveSecretPath(targetPath) {
  const base = path.basename(targetPath).toLowerCase();
  if (
    base === ".env" ||
    base.startsWith(".env.") ||
    base.endsWith(".pem") ||
    base.endsWith(".key") ||
    base.endsWith(".p12") ||
    base.includes("id_rsa") ||
    base.includes("id_ed25519") ||
    base.includes("credentials")
  ) {
    return true;
  }
  return FORBIDDEN_PATH_SEGMENTS.some((seg) => targetPath.includes(seg));
}

function getDefaultAllowedRoots(extraRoots = []) {
  const home = os.homedir();
  const base = [
    path.join(home, "Downloads"),
    path.join(home, "Documents"),
    path.join(home, "Desktop"),
  ];
  for (const r of extraRoots) {
    if (typeof r === "string" && r.trim()) base.push(path.resolve(r));
  }
  return [...new Set(base.map((p) => path.resolve(p)))];
}

function resolveSafePath(rawPath, extraRoots = []) {
  if (typeof rawPath !== "string" || !rawPath.trim()) {
    throw Error("A valid local path is required.");
  }
  const home = os.homedir();
  let expanded = rawPath.trim();
  if (expanded === "~") expanded = home;
  else if (expanded.startsWith("~/"))
    expanded = path.join(home, expanded.slice(2));
  else if (/^(downloads|documents|desktop)$/i.test(expanded)) {
    expanded = path.join(
      home,
      expanded[0].toUpperCase() + expanded.slice(1).toLowerCase(),
    );
  }
  const resolved = path.resolve(expanded);
  if (isSensitiveSecretPath(resolved)) {
    throw Error("Access to credential or sensitive system paths is blocked.");
  }
  const allowedRoots = getDefaultAllowedRoots(extraRoots);
  const insideAllowed = allowedRoots.some(
    (root) => resolved === root || resolved.startsWith(root + path.sep),
  );
  if (!insideAllowed) {
    throw Error(
      "Path is outside allowed user folders (Downloads, Documents, Desktop, or active project).",
    );
  }
  return resolved;
}

function resolveMacApp(rawName) {
  if (typeof rawName !== "string" || !rawName.trim()) {
    throw Error("Application name is required.");
  }
  const clean = rawName
    .trim()
    .replace(/\.app$/i, "")
    .replace(/\s+/g, " ");
  if (/[\/\\`$;&|<>]/.test(clean) || clean.length > 80) {
    throw Error("Invalid application name.");
  }
  const key = clean.toLowerCase();
  const canonical = Object.hasOwn(KNOWN_MAC_APPS, key)
    ? KNOWN_MAC_APPS[key]
    : clean;
  return canonical;
}

function findInstalledMacApp(rawName, existsSync = fs.existsSync) {
  const canonical = resolveMacApp(rawName);
  const home = os.homedir();
  const candidates = [
    `/Applications/${canonical}.app`,
    `/System/Applications/${canonical}.app`,
    `/System/Applications/Utilities/${canonical}.app`,
    path.join(home, "Applications", `${canonical}.app`),
  ];
  const installedPath = candidates.find((p) => existsSync(p)) || null;
  return {
    name: canonical,
    installed: Boolean(installedPath),
    appPath: installedPath,
  };
}

function validateUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim() || rawUrl.length > 2048) {
    throw Error("URL must be a non-empty web address.");
  }
  let candidate = rawUrl.trim();
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) {
    candidate = "https://" + candidate;
  }
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw Error("Invalid URL format.");
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw Error(`Blocked unsafe URL protocol: ${parsed.protocol}`);
  }
  return parsed.toString();
}

function classifyRisk(step) {
  const action = step.action;
  if (action === "request_approval") return "sensitive";
  const textToCheck = [
    step.description || "",
    step.args?.target || "",
    step.args?.option || "",
    step.args?.query || "",
    step.args?.text || "",
    step.args?.url || "",
    step.args?.reason || "",
  ].join(" ");
  if (SENSITIVE_KEYWORDS_RE.test(textToCheck)) {
    return "sensitive";
  }
  if (
    [
      "click",
      "click_optional",
      "click_element",
      "type_text",
      "select_option",
      "enter_text",
      "press_key",
      "scroll",
    ].includes(action)
  ) {
    return "interactive";
  }
  if (
    [
      "open_application",
      "focus_application",
      "open_url",
      "navigate",
      "open_file",
    ].includes(action)
  ) {
    return "navigation";
  }
  return "read_only";
}

function validateStep(rawStep, index = 0, { allowedRoots = [] } = {}) {
  if (!rawStep || typeof rawStep !== "object" || Array.isArray(rawStep)) {
    throw Error(`Step ${index + 1}: expected an action object.`);
  }
  const action = rawStep.action;
  if (!ALLOWED_ACTIONS.includes(action)) {
    throw Error(`Unsupported agent action: ${String(action || "unknown")}`);
  }
  const args =
    rawStep.args && typeof rawStep.args === "object" ? { ...rawStep.args } : {};
  const description =
    typeof rawStep.description === "string"
      ? rawStep.description.trim().slice(0, 240)
      : action;

  switch (action) {
    case "open_application":
    case "focus_application": {
      const appName = resolveMacApp(args.app ?? rawStep.app ?? args.name ?? "");
      args.app = appName;
      break;
    }
    case "open_url":
    case "navigate": {
      args.url = validateUrl(args.url ?? rawStep.url ?? "");
      if (args.browser != null) {
        args.browser = resolveMacApp(String(args.browser));
      }
      if (args.waitForText != null) {
        args.waitForText = String(args.waitForText).trim().slice(0, 160);
      }
      break;
    }
    case "find_element": {
      const q = String(args.query ?? rawStep.query ?? "")
        .trim()
        .slice(0, 160);
      const role = String(args.role ?? rawStep.role ?? "")
        .trim()
        .slice(0, 40);
      if (!q && !role) {
        throw Error(`Step ${index + 1}: find_element requires query or role.`);
      }
      if (q) args.query = q;
      if (role) args.role = role;
      break;
    }
    case "read_visible_text": {
      if (args.query != null) {
        args.query = String(args.query).trim().slice(0, 160);
      }
      break;
    }
    case "click_element": {
      const ref = typeof args.ref === "string" ? args.ref.trim() : "";
      const q = String(args.query ?? rawStep.query ?? "")
        .trim()
        .slice(0, 160);
      const role = String(args.role ?? rawStep.role ?? "")
        .trim()
        .slice(0, 40);
      if (ref && !/^e\d{1,15}$/.test(ref)) {
        throw Error(`Step ${index + 1}: invalid element ref "${ref}".`);
      }
      if (!ref && !q && !role) {
        throw Error(
          `Step ${index + 1}: click_element requires ref, query, or role.`,
        );
      }
      if (ref) args.ref = ref;
      if (q) args.query = q;
      if (role) args.role = role;
      break;
    }
    case "select_option": {
      if (
        typeof args.ref !== "string" ||
        !/^e\d{1,15}$/.test(args.ref) ||
        typeof args.option !== "string" ||
        !args.option.trim() ||
        args.option.length > 160
      )
        throw Error(
          "Selection requires a current ref and one exact option label",
        );
      args.option = args.option.trim();
      break;
    }
    case "enter_text": {
      const text = args.text ?? rawStep.text;
      if (typeof text !== "string" || !text.length || text.length > 2000) {
        throw Error(
          `Step ${index + 1}: enter_text requires a 1-2000 character string.`,
        );
      }
      if (SENSITIVE_KEYWORDS_RE.test(text) && /\d{4,}/.test(text)) {
        throw Error(
          "Refused to auto-type text resembling credentials or codes.",
        );
      }
      const ref = typeof args.ref === "string" ? args.ref.trim() : "";
      const q = String(args.query ?? rawStep.query ?? "")
        .trim()
        .slice(0, 160);
      const role = String(args.role ?? rawStep.role ?? "")
        .trim()
        .slice(0, 40);
      if (ref && !/^e\d{1,15}$/.test(ref)) {
        throw Error(`Step ${index + 1}: invalid element ref "${ref}".`);
      }
      if (!ref && !q && !role) {
        args.role = "textbox";
      } else {
        if (ref) args.ref = ref;
        if (q) args.query = q;
        if (role) args.role = role;
      }
      args.text = text;
      args.submit = Boolean(args.submit);
      args.clearFirst = args.clearFirst !== false;
      break;
    }
    case "wait_for_state": {
      if (args.text != null) args.text = String(args.text).trim().slice(0, 160);
      if (args.urlContains != null)
        args.urlContains = String(args.urlContains).trim().slice(0, 160);
      if (args.role != null) args.role = String(args.role).trim().slice(0, 40);
      const ms = Number(args.timeoutMs ?? 6000);
      args.timeoutMs = Number.isFinite(ms)
        ? Math.min(15000, Math.max(300, Math.round(ms)))
        : 6000;
      break;
    }
    case "verify_state": {
      if (args.milestoneId != null)
        args.milestoneId = String(args.milestoneId).trim().slice(0, 80);
      if (args.expectText != null)
        args.expectText = String(args.expectText).trim().slice(0, 160);
      if (args.expectUrlContains != null)
        args.expectUrlContains = String(args.expectUrlContains)
          .trim()
          .slice(0, 160);
      if (args.expectTitleContains != null)
        args.expectTitleContains = String(args.expectTitleContains)
          .trim()
          .slice(0, 160);
      if (args.expectElement != null)
        args.expectElement = String(args.expectElement).trim().slice(0, 160);
      break;
    }
    case "click":
    case "click_optional": {
      const target =
        typeof args.target === "string" ? args.target.trim().slice(0, 96) : "";
      const hasCoords = args.x != null || args.y != null;
      if (hasCoords) {
        if (
          !Number.isFinite(args.x) ||
          !Number.isFinite(args.y) ||
          args.x < 0 ||
          args.x > 1000 ||
          args.y < 0 ||
          args.y > 1000
        ) {
          throw Error(
            `Step ${index + 1}: click coordinates must be between 0 and 1000.`,
          );
        }
        args.x = Math.round(args.x);
        args.y = Math.round(args.y);
      } else if (!target) {
        throw Error(
          `Step ${index + 1}: click requires a target label or (x, y) coordinates.`,
        );
      }
      if (target) args.target = target;
      args.exactTarget = args.exactTarget === true;
      args.button = args.button === "right" ? "right" : "left";
      args.count = args.count === 2 ? 2 : 1;
      args.expectedApp = String(args.expectedApp ?? "")
        .trim()
        .slice(0, 100);
      args.contextExpectedAll = Array.isArray(args.contextExpectedAll)
        ? args.contextExpectedAll
            .map((v) => String(v).trim())
            .filter(Boolean)
            .slice(0, 12)
        : [];
      args.contextExpectedAny = Array.isArray(args.contextExpectedAny)
        ? args.contextExpectedAny
            .map((v) => String(v).trim())
            .filter(Boolean)
            .slice(0, 12)
        : [];
      break;
    }
    case "type_text": {
      const text = args.text ?? rawStep.text;
      if (typeof text !== "string" || !text.length || text.length > 2000) {
        throw Error(
          `Step ${index + 1}: type_text requires a 1-2000 character string.`,
        );
      }
      if (SENSITIVE_KEYWORDS_RE.test(text) && /\d{4,}/.test(text)) {
        throw Error(
          "Refused to auto-type text resembling credentials or codes.",
        );
      }
      args.text = text;
      break;
    }
    case "press_key": {
      const rawKey = String(args.key ?? rawStep.key ?? "");
      const norm = normalizeShortcut(rawKey);
      if (!CHORD_ONLY.test(norm)) {
        throw Error(`Step ${index + 1}: unsupported key shortcut "${rawKey}".`);
      }
      args.key = norm;
      break;
    }
    case "scroll": {
      const dy = Number(args.dy ?? rawStep.dy ?? 500);
      if (!Number.isInteger(dy) || Math.abs(dy) > 3000) {
        throw Error(
          `Step ${index + 1}: scroll dy must be an integer between -3000 and 3000.`,
        );
      }
      args.dy = dy;
      break;
    }
    case "wait": {
      const ms = Number(args.ms ?? rawStep.ms ?? 700);
      if (!Number.isFinite(ms) || ms < 50 || ms > 5000) {
        args.ms = Math.min(
          5000,
          Math.max(100, Number.isFinite(ms) ? Math.round(ms) : 700),
        );
      } else {
        args.ms = Math.round(ms);
      }
      break;
    }
    case "capture_screen":
    case "inspect_window":
    case "read_accessibility": {
      if (args.query != null)
        args.query = String(args.query).trim().slice(0, 160);
      if (args.reason != null)
        args.reason = String(args.reason).trim().slice(0, 200);
      break;
    }
    case "find_text": {
      const q = String(args.query ?? rawStep.query ?? "").trim();
      if (!q || q.length > 160) {
        throw Error(`Step ${index + 1}: find_text requires a short query.`);
      }
      args.query = q;
      break;
    }
    case "verify_milestone": {
      const id = String(args.id ?? "")
        .trim()
        .slice(0, 80);
      if (!id)
        throw Error(`Step ${index + 1}: verify_milestone requires an id.`);
      args.id = id;
      args.expected = String(args.expected ?? "")
        .trim()
        .slice(0, 160);
      args.expectedAll = Array.isArray(args.expectedAll)
        ? args.expectedAll
            .map((v) => String(v).trim())
            .filter(Boolean)
            .slice(0, 12)
        : [];
      args.expectedAny = Array.isArray(args.expectedAny)
        ? args.expectedAny
            .map((v) => String(v).trim())
            .filter(Boolean)
            .slice(0, 12)
        : [];
      args.forbiddenAny = Array.isArray(args.forbiddenAny)
        ? args.forbiddenAny
            .map((v) => String(v).trim())
            .filter(Boolean)
            .slice(0, 12)
        : [];
      args.visualExpectedAny = Array.isArray(args.visualExpectedAny)
        ? args.visualExpectedAny
            .map((v) => String(v).trim())
            .filter(Boolean)
            .slice(0, 12)
        : [];
      args.expectedApp = String(args.expectedApp ?? "")
        .trim()
        .slice(0, 100);
      args.outcomeWhenMissing = ["blocked", "partial"].includes(
        args.outcomeWhenMissing,
      )
        ? args.outcomeWhenMissing
        : "partial";
      args.required = args.required !== false;
      break;
    }
    case "list_directory": {
      args.path = resolveSafePath(args.path || "~/Downloads", allowedRoots);
      if (args.filterExt != null) {
        const ext = String(args.filterExt).trim().toLowerCase();
        args.filterExt = ext.startsWith(".") ? ext : "." + ext;
      }
      args.sortBy = args.sortBy === "mtime" ? "mtime" : "name";
      break;
    }
    case "read_file": {
      const resolved = resolveSafePath(args.path || "", allowedRoots);
      const ext = path.extname(resolved).toLowerCase();
      if (!READABLE_TEXT_EXTS.has(ext)) {
        throw Error(
          `read_file supports text files only (${ext || "no extension"} rejected).`,
        );
      }
      args.path = resolved;
      break;
    }
    case "open_file": {
      args.path = resolveSafePath(args.path || "", allowedRoots);
      break;
    }
    case "request_approval": {
      args.reason = String(
        args.reason || description || "Confirm action before proceeding.",
      ).slice(0, 240);
      args.summary = String(args.summary || args.reason).slice(0, 400);
      break;
    }
    case "complete_task": {
      args.summary = String(
        args.summary || description || "Task completed.",
      ).slice(0, 500);
      args.verified = args.verified === true;
      break;
    }
  }

  const normalized = { action, args, description };
  normalized.requiresMilestones = Array.isArray(rawStep.requiresMilestones)
    ? rawStep.requiresMilestones
        .map((id) => String(id).trim().slice(0, 80))
        .filter(Boolean)
        .slice(0, 12)
    : [];
  normalized.risk = classifyRisk(normalized);
  return normalized;
}

function validatePlan(rawPlan, options = {}) {
  if (!rawPlan || typeof rawPlan !== "object" || Array.isArray(rawPlan)) {
    throw Error("Planner output must be a JSON object.");
  }
  const steps = rawPlan.steps;
  if (!Array.isArray(steps) || steps.length === 0) {
    throw Error("Plan must include at least 1 action step.");
  }
  if (steps.length > MAX_PLAN_STEPS) {
    throw Error(`Plan exceeds maximum allowed steps (${MAX_PLAN_STEPS}).`);
  }
  const validatedSteps = steps.map((s, idx) => validateStep(s, idx, options));
  const milestones = Array.isArray(rawPlan.milestones)
    ? rawPlan.milestones.slice(0, 20).map((m, idx) => ({
        id: String(m?.id || `milestone_${idx + 1}`)
          .trim()
          .slice(0, 80),
        label: String(m?.label || m?.id || `Milestone ${idx + 1}`)
          .trim()
          .slice(0, 200),
        required: m?.required !== false,
        outcomeWhenMissing: ["blocked", "partial"].includes(
          m?.outcomeWhenMissing,
        )
          ? m.outcomeWhenMissing
          : "partial",
      }))
    : [];
  const milestoneIds = new Set(milestones.map((milestone) => milestone.id));
  if (milestoneIds.size !== milestones.length) {
    throw Error("Plan milestone identifiers must be unique.");
  }
  const verificationIds = new Set(
    validatedSteps
      .filter((step) => step.action === "verify_milestone")
      .map((step) => step.args.id),
  );
  if (
    milestones.some((milestone) => !verificationIds.has(milestone.id)) ||
    validatedSteps.some(
      (step) =>
        step.action === "verify_milestone" && !milestoneIds.has(step.args.id),
    )
  ) {
    throw Error("Every plan milestone must have a matching verification step.");
  }
  const verificationIndexes = new Map(
    validatedSteps
      .map((step, index) =>
        step.action === "verify_milestone" ? [step.args.id, index] : null,
      )
      .filter(Boolean),
  );
  for (const [index, step] of validatedSteps.entries()) {
    for (const requiredId of step.requiresMilestones) {
      const verifiedAt = verificationIndexes.get(requiredId);
      if (verifiedAt == null || verifiedAt >= index) {
        throw Error(
          `Step ${index + 1} requires a prior verification of milestone "${requiredId}".`,
        );
      }
    }
  }
  return {
    goal: String(rawPlan.goal || "")
      .trim()
      .slice(0, 400),
    category: String(rawPlan.category || "multi_step")
      .trim()
      .slice(0, 40),
    milestones,
    steps: validatedSteps,
  };
}

function classifyIntent(rawText) {
  if (typeof rawText !== "string") return "information";
  const text = rawText.trim();
  if (!text) return "information";

  if (/^(?:(?:run|save|delete)\s+workflow|list\s+workflows)\b/i.test(text)) {
    return "simple_command";
  }

  const pureInfo =
    /^(?:explain|what\s+(?:is|are|does|do|was|were)|how\s+(?:does|do|can|to)|why\s+(?:does|do|is|are)|summarize|define|compare|write\s+(?:a|an|some)\s+(?:poem|haiku|essay|function|script|code)|who\s+is)\b/i;

  const desktopTaskCue =
    /\b(?:open|launch|focus|switch\s+to|calculate|compute|search\s+(?:brave|safari|chrome|google|the\s+web|for|on)|look\s+up|navigate\s+to|go\s+to|visit|find\s+(?:me\s+)?(?:the\s+)?(?:latest|newest|tickets?|downloads?|file|pdf|showtimes?|products?|docs?|documentation)|check\s+.*?\s+on\b|show\s+me\s+the\s+latest|bookmyshow|brave|calculator|whatsapp|code\s+editor|vs\s*code|cursor|xcode|downloads\s+folder|desktop\s+folder|documents\s+folder)\b/i;

  const urlCue =
    /(?:https?:\/\/|\b[a-z0-9-]+\.(?:com|org|net|io|dev|in|edu|gov)\b)/i;

  if (desktopTaskCue.test(text) || urlCue.test(text)) {
    // Reject obvious pure-knowledge questions like "What is Brave?" unless action verb present
    if (
      /^(?:what\s+is|explain|define|compare)\b/i.test(text) &&
      !/\b(?:open|launch|search|navigate|calculate|find|show\s+me\s+the\s+latest|go\s+to)\b/i.test(
        text,
      )
    ) {
      return "information";
    }
    return "desktop_task";
  }

  if (pureInfo.test(text)) return "information";
  return "information";
}

const MONTHS = [
  ["january", "jan"],
  ["february", "feb"],
  ["march", "mar"],
  ["april", "apr"],
  ["may", "may"],
  ["june", "jun"],
  ["july", "jul"],
  ["august", "aug"],
  ["september", "sep", "sept"],
  ["october", "oct"],
  ["november", "nov"],
  ["december", "dec"],
];

function parseRequestedDate(rawText, referenceDate = new Date()) {
  if (typeof rawText !== "string" || !rawText.trim()) return null;
  const text = rawText.trim();
  const monthPat = MONTHS.flat().join("|");
  const mdy = new RegExp(
    `\\b(${monthPat})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*(\\d{4}))?\\b`,
    "i",
  ).exec(text);
  const dmy = new RegExp(
    `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${monthPat})(?:,?\\s*(\\d{4}))?\\b`,
    "i",
  ).exec(text);

  let monthRaw = "";
  let day = 0;
  let explicitYear = 0;
  if (mdy) {
    monthRaw = mdy[1].toLowerCase();
    day = Number(mdy[2]);
    explicitYear = mdy[3] ? Number(mdy[3]) : 0;
  } else if (dmy) {
    day = Number(dmy[1]);
    monthRaw = dmy[2].toLowerCase();
    explicitYear = dmy[3] ? Number(dmy[3]) : 0;
  } else {
    return null;
  }

  if (!Number.isInteger(day) || day < 1 || day > 31) return null;
  const monthIndex = MONTHS.findIndex((forms) => forms.includes(monthRaw));
  if (monthIndex < 0) return null;
  const monthLong =
    MONTHS[monthIndex][0][0].toUpperCase() + MONTHS[monthIndex][0].slice(1);
  const monthShort =
    MONTHS[monthIndex][1][0].toUpperCase() + MONTHS[monthIndex][1].slice(1);

  let year = explicitYear || referenceDate.getFullYear();
  if (!explicitYear) {
    const refMonth = referenceDate.getMonth();
    const refDay = referenceDate.getDate();
    if (monthIndex < refMonth || (monthIndex === refMonth && day < refDay)) {
      year += 1;
    }
  }

  return {
    day,
    monthIndex,
    monthShort,
    monthLong,
    year,
    displayLabel: `${monthLong} ${day}, ${year}`,
    matchTokens: [
      `${day} ${monthShort.toLowerCase()}`,
      `${monthShort.toLowerCase()} ${day}`,
      `${day} ${monthLong.toLowerCase()}`,
      `${monthLong.toLowerCase()} ${day}`,
    ],
  };
}

module.exports = {
  ALLOWED_ACTIONS,
  MAX_PLAN_STEPS,
  KNOWN_MAC_APPS,
  classifyRisk,
  classifyIntent,
  parseRequestedDate,
  validateUrl,
  validateStep,
  validatePlan,
  resolveMacApp,
  findInstalledMacApp,
  resolveSafePath,
  getDefaultAllowedRoots,
  isSensitiveSecretPath,
};
