const { EventEmitter } = require("node:events");
const { execFile, spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const WebSocket = require("ws");
const { findInstalledMacApp, validateUrl } = require("./action-schema");

const execFileAsync = promisify(execFile);

const DEFAULT_CDP_TIMEOUT_MS = 10000;
const MAX_ELEMENTS = 140;
const MAX_TEXT_CHARS = 4500;
const MAX_DOM_SCAN_NODES = 4500;

const INTERACTIVE_AX_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "checkbox",
  "radio",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "switch",
  "listbox",
  "spinbutton",
]);

const SENSITIVE_FIELD_RE =
  /\b(?:password|passcode|otp|pin\b|cvv|cvc|upi|card\s*number|credit\s*card|ssn|secret)\b/i;

const BLOCKED_ACTION_TEXT_RE =
  /\b(?:pay\s*now|proceed\s*to\s*pay|confirm\s*booking|complete\s*purchase|place\s*order|buy\s*now|make\s*payment|checkout|authorize\s*payment)\b/i;

// Fixed read-only DOM inspectors (never executed from model or page strings).
const READONLY_PAGE_STATE_FN = `function () {
  var body = document.body;
  var text = body ? (body.innerText || "") : "";
  var headings = Array.prototype.slice
    .call(document.querySelectorAll("h1, h2, h3, [role='heading']"))
    .slice(0, 15)
    .map(function (el) { return (el.innerText || el.textContent || "").trim(); })
    .filter(Boolean);
  return {
    url: String(location.href || ""),
    title: String(document.title || ""),
    readyState: String(document.readyState || ""),
    visibleText: text.slice(0, 8000),
    headings: headings,
    scrollY: Math.round(window.scrollY || 0),
    viewportWidth: Math.round(window.innerWidth || 0),
    viewportHeight: Math.round(window.innerHeight || 0),
  };
}`;

// Shared in-page read-only geometry/hit-test helpers included in inspector calls.
const INPAGE_HIT_HELPERS_SRC = `
  function expandShadowLayer(node, x, y, guard) {
    if (!node || !node.shadowRoot || guard >= 6) return [node];
    var inner = node.shadowRoot.elementsFromPoint(x, y) || [];
    if (!inner.length || inner[0] === node) return [node];
    var res = [];
    for (var k = 0; k < inner.length; k++) {
      if (inner[k] === node) continue;
      var expanded = expandShadowLayer(inner[k], x, y, guard + 1);
      for (var m = 0; m < expanded.length; m++) res.push(expanded[m]);
    }
    res.push(node);
    return res;
  }
  function deepElementsFromPoint(x, y) {
    var out = [];
    var stack = document.elementsFromPoint(x, y) || [];
    for (var i = 0; i < stack.length; i++) {
      var layers = expandShadowLayer(stack[i], x, y, 0);
      for (var j = 0; j < layers.length; j++) out.push(layers[j]);
    }
    return out;
  }
  function isNodeOrRelated(candidate, hit) {
    if (!candidate || !hit) return false;
    if(candidate === hit) return true;
    if(!candidate.contains(hit)) return false;
    for(var node=hit; node && node!==candidate; node=node.parentElement){
      if(node.matches("button,input,select,textarea,a[href],[role=button],[role=link],[onclick]")) return false;
    }
    return true;
  }
  function choices(el){
    if(el.tagName!=="SELECT" || el.multiple || el.options.length>100)return null;
    return Array.from(el.options,o=>({label:o.label.trim(),value:o.value,disabled:o.matches(":disabled")||o.hidden||!!o.closest("[hidden]")}));
  }
  function identity(el){
    return JSON.stringify([el.tagName,el.id,el.type,el.name,el.href,el.innerText,el.getAttribute("aria-label"),el.getAttribute("aria-labelledby"),el.title,el.placeholder,el.getAttribute("role"),el.getAttribute("data-id"),el.getAttribute("onclick"),el.form?.action,el.parentElement?.id,choices(el),el.labels?.[0]?.innerText]);
  }
  function probeHitPoints(el, rect, vw, vh) {
    var left = Math.max(0, rect.left);
    var top = Math.max(0, rect.top);
    var right = Math.min(vw, rect.right);
    var bottom = Math.min(vh, rect.bottom);
    if (right - left < 2 || bottom - top < 2) {
      return { visibleInView: false, centerCovered: false, partiallyCovered: false, hitPoint: null };
    }
    var w = right - left;
    var h = bottom - top;
    var ratios = [
      [0.5, 0.5],
      [0.25, 0.25],
      [0.75, 0.25],
      [0.25, 0.75],
      [0.75, 0.75],
    ];
    var centerCovered = false;
    var anyExposed = false;
    var chosen = null;
    for (var i = 0; i < ratios.length; i++) {
      var sx = Math.min(vw - 1, Math.max(0, Math.round(left + w * ratios[i][0])));
      var sy = Math.min(vh - 1, Math.max(0, Math.round(top + h * ratios[i][1])));
      var stack = deepElementsFromPoint(sx, sy);
      var topEl = stack[0] || null;
      var exposed = isNodeOrRelated(el, topEl);
      if (i === 0 && !exposed) centerCovered = true;
      if (exposed) {
        anyExposed = true;
        if (!chosen) chosen = { x: sx, y: sy };
      }
    }
    return {
      visibleInView: anyExposed,
      centerCovered: centerCovered,
      partiallyCovered: anyExposed && centerCovered,
      hitPoint: chosen,
    };
  }
`;

const READONLY_ELEMENT_INSPECT_FN = `function () {
  var el = this;
  if (!el || el.nodeType !== 1 || !el.isConnected) return null;
  ${INPAGE_HIT_HELPERS_SRC}
  var style = window.getComputedStyle(el);
  var rect = el.getBoundingClientRect();
  var vw = window.innerWidth || 1360;
  var vh = window.innerHeight || 880;
  var visible =
    style.display !== "none" &&
    style.visibility !== "hidden" &&
    parseFloat(style.opacity || "1") > 0 &&
    rect.width >= 2 &&
    rect.height >= 2;
  var hitPoint = null;
  var partiallyCovered = false;
  if (visible && rect.bottom > 0 && rect.top < vh && rect.right > 0 && rect.left < vw) {
    var probe = probeHitPoints(el, rect, vw, vh);
    if (!probe.visibleInView) visible = false;
    partiallyCovered = probe.partiallyCovered;
    hitPoint = probe.hitPoint;
  }
  var isDisabled =
    Boolean(el.disabled) ||
    el.getAttribute("aria-disabled") === "true" ||
    el.getAttribute("aria-hidden") === "true";
  var inputType = String(el.type || "").toLowerCase();
  var rawVal = typeof el.value === "string" ? el.value : "";
  var isPwd = inputType === "password";
  var txt = (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 180);
  var label = (
    el.getAttribute("aria-label") ||
    el.getAttribute("title") ||
    el.getAttribute("placeholder") ||
    el.getAttribute("alt") ||
    txt
  ).replace(/\\s+/g, " ").trim().slice(0, 180);
  return {
    tag: String(el.tagName || "").toLowerCase(),
    inputType: inputType,
    text: txt,
    label: label,
    placeholder: String(el.getAttribute("placeholder") || "").slice(0, 120),
    href: typeof el.href === "string" ? el.href.slice(0, 260) : "",
    value: isPwd ? "[REDACTED]" : rawVal.slice(0, 160),
    disabled: isDisabled,
    visible: visible,
    partiallyCovered: partiallyCovered,
    hitPoint: hitPoint,
    selected: el.getAttribute("aria-selected") === "true" || Boolean(el.selected),
    rect: {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    },
  };
}`;

const READONLY_DOM_INTERACTIVE_FALLBACK_FN = `function (snapId) {
  // Selector marker preserved for deterministic test compatibility: a[href], button, input
  var sId = Number(snapId) || 1;
  var vw = window.innerWidth || 1360;
  var vh = window.innerHeight || 880;
  ${INPAGE_HIT_HELPERS_SRC}

  var registry = Object.create(null);
  globalThis.__vexDomRegistry = { snapshotId: sId, nodes: registry, document, url:location.href, identities:Object.create(null) };
  var regSeq = 0;

  // Collect lightweight :hover cursor:pointer base selectors from accessible stylesheets.
  var hoverSelectors = [];
  try {
    var sheets = document.styleSheets || [];
    for (var s = 0; s < sheets.length && hoverSelectors.length < 64; s++) {
      var rules;
      try { rules = sheets[s].cssRules; } catch (_e) { continue; }
      if (!rules) continue;
      for (var r = 0; r < rules.length && hoverSelectors.length < 64; r++) {
        var rule = rules[r];
        if (!rule || !rule.selectorText || !rule.style) continue;
        if (rule.selectorText.indexOf(":hover") !== -1 && rule.style.cursor === "pointer") {
          var cleaned = rule.selectorText
            .split(",")
            .map(function (part) { return part.replace(/:hover\\b/g, "").trim(); })
            .filter(function (part) { return part && part.indexOf(":") === -1; });
          for (var c = 0; c < cleaned.length; c++) hoverSelectors.push(cleaned[c]);
        }
      }
    }
  } catch (_e) {}

  var hoverMatchesSet = new Set();
  for (var hIdx = 0; hIdx < hoverSelectors.length; hIdx++) {
    try {
      var matched = document.querySelectorAll(hoverSelectors[hIdx]);
      for (var m = 0; m < matched.length && m < 200; m++) hoverMatchesSet.add(matched[m]);
    } catch (_e) {}
  }

  var WIDGET_ROLES = new Set([
    "button", "link", "textbox", "searchbox", "combobox", "checkbox",
    "radio", "tab", "menuitem", "menuitemcheckbox", "menuitemradio",
    "option", "switch", "listbox", "spinbutton"
  ]);
  var NATIVE_INTERACTIVE_TAGS = new Set(["a", "button", "input", "select", "textarea", "option"]);

  function hasExplicitOwnHandler(el) {
    return (
      el.hasAttribute("onclick") ||
      el.hasAttribute("ng-click") ||
      el.hasAttribute("jsaction") ||
      Boolean(el.getAttribute("tabindex") && el.getAttribute("tabindex") !== "-1") ||
      el.getAttribute("contenteditable") === "true"
    );
  }

  function hasHoverPointer(el) {
    if (hoverMatchesSet.has(el)) return true;
    var cls = typeof el.className === "string" ? el.className : "";
    return cls.indexOf("hover:cursor-pointer") !== -1;
  }

  function isSameCardRootCovered(el, capturedRoots) {
    if (!capturedRoots.length) return null;
    var cur = el.parentElement || (el.getRootNode && el.getRootNode().host) || null;
    var depth = 0;
    while (cur && depth < 8) {
      if (capturedRoots.indexOf(cur) !== -1) return cur;
      cur = cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
      depth++;
    }
    return null;
  }

  function extractPrimaryName(el, role, isRichCard) {
    var direct = (
      el.getAttribute("aria-label") ||
      el.getAttribute("placeholder") ||
      el.labels?.[0]?.innerText ||
      el.getAttribute("title") ||
      el.getAttribute("alt") ||
      ""
    ).replace(/\\s+/g, " ").trim();
    if (direct) return direct.slice(0, 160);
    if (isRichCard) {
      var titleEl =
        el.querySelector("h1, h2, h3, h4, [role='heading']") ||
        el.querySelector(
          "[data-testid*='title'], [class*='title'], [class*='Title'], [class*='name'], [class*='Name']",
        ) ||
        el.querySelector("img[alt]");
      if (titleEl) {
        var tVal = (
          titleEl.getAttribute("alt") ||
          titleEl.getAttribute("title") ||
          titleEl.innerText ||
          titleEl.textContent ||
          ""
        ).replace(/\\s+/g, " ").trim();
        if (tVal) return tVal.slice(0, 140);
      }
      var lines = String(el.innerText || el.textContent || "")
        .split(/\\n+/)
        .map(function (l) { return l.replace(/\\s+/g, " ").trim(); })
        .filter(Boolean);
      if (lines.length) {
        // Skip short badge-like tokens if a fuller title line exists nearby.
        var substantive = lines.find(function (l) {
          return l.length >= 3 && !/^(?:ua\\d*\\+?|u\\/a|promoted|ad|new|\\d+(?:\\.\\d+)?\\/10)$/i.test(l);
        });
        return (substantive || lines[0]).slice(0, 140);
      }
    }
    return (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 160);
  }

  function isInsideNavOrFooter(el) {
    var cur = el;
    var depth = 0;
    while (cur && cur.nodeType === 1 && depth < 12) {
      var t = String(cur.tagName || "").toLowerCase();
      var r = String(cur.getAttribute("role") || "").toLowerCase();
      if (t === "nav" || t === "footer" || r === "navigation" || r === "contentinfo") return true;
      cur = cur.parentElement;
      depth++;
    }
    return false;
  }

  var modalDialogs = Array.prototype.slice.call(
    document.querySelectorAll("[role='dialog'][aria-modal='true'], dialog[open], [role='dialog']")
  ).filter(function (d) {
    var st = window.getComputedStyle(d);
    var dr = d.getBoundingClientRect();
    return st.display !== "none" && st.visibility !== "hidden" && dr.width > 80 && dr.height > 60;
  });

  var inViewportMain = [];
  var belowFoldMain = [];
  var navAndFooter = [];
  var capturedCardRoots = [];
  var cardNameMap = new WeakMap();

  var stack = [{ node: document.body || document.documentElement, inShadow: false }];
  var scanned = 0;

  while (stack.length && scanned < ${MAX_DOM_SCAN_NODES}) {
    var frame = stack.pop();
    var el = frame.node;
    if (!el || el.nodeType !== 1) continue;
    scanned++;

    var tag = String(el.tagName || "").toLowerCase();
    if (tag === "script" || tag === "style" || tag === "noscript" || tag === "template") continue;
    if (el.getAttribute("aria-hidden") === "true") continue;

    var style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity || "1") <= 0) {
      continue;
    }

    // Traverse children (reverse push so DFS follows document order), including open Shadow DOM.
    if (el.shadowRoot && el.shadowRoot.children) {
      for (var sr = el.shadowRoot.children.length - 1; sr >= 0; sr--) {
        stack.push({ node: el.shadowRoot.children[sr], inShadow: true });
      }
    }
    if (el.children) {
      for (var ch = el.children.length - 1; ch >= 0; ch--) {
        stack.push({ node: el.children[ch], inShadow: frame.inShadow });
      }
    }

    var roleAttr = String(el.getAttribute("role") || "").toLowerCase();
    var isNativeInteractive =
      NATIVE_INTERACTIVE_TAGS.has(tag) && (tag !== "a" || el.hasAttribute("href"));
    var isAriaWidget = WIDGET_ROLES.has(roleAttr);
    var ownHandler = hasExplicitOwnHandler(el);
    var hoverPtr = hasHoverPointer(el);
    var computedPtr = style.cursor === "pointer";
    var enclosingCard = isSameCardRootCovered(el, capturedCardRoots);

    var parentStyle = el.parentElement ? window.getComputedStyle(el.parentElement) : null;
    var pointerInheritedOnly =
      computedPtr &&
      parentStyle &&
      parentStyle.cursor === "pointer" &&
      !hoverPtr &&
      !ownHandler &&
      !isNativeInteractive &&
      !isAriaWidget;

    var isCandidate =
      isNativeInteractive ||
      isAriaWidget ||
      ownHandler ||
      hoverPtr ||
      (computedPtr && !pointerInheritedOnly && !enclosingCard);

    // If inside an already-captured card, allow only genuine distinct inner controls (button/link/input), not text spans.
    if (enclosingCard && !(isNativeInteractive || isAriaWidget || ownHandler || hoverPtr)) {
      isCandidate = false;
    }

    if (!isCandidate || tag === "body" || tag === "html" || tag === "iframe") continue;

    var rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;

    var inView = rect.bottom > 0 && rect.top < vh && rect.right > 0 && rect.left < vw;
    var partiallyCovered = false;
    var hitPoint = null;
    if (inView) {
      var probe = probeHitPoints(el, rect, vw, vh);
      if (!probe.visibleInView) continue;
      partiallyCovered = probe.partiallyCovered;
      hitPoint = probe.hitPoint;
    }

    var type = String(el.type || "").toLowerCase();
    var isCardContainer =
      (tag === "a" || tag === "div" || tag === "li" || tag === "article" || tag === "section") &&
      (el.children.length > 1 || Boolean(el.querySelector("img, h1, h2, h3, h4")));
    var role =
      roleAttr ||
      (tag === "select" ? "combobox" : tag === "a" ? "link"
        : tag === "button" ? "button"
        : (tag === "textarea" || (tag === "input" && !["button", "submit", "reset", "checkbox", "radio"].includes(type)))
          ? (type === "search" ? "searchbox" : "textbox")
          : type === "checkbox" ? "checkbox"
          : type === "radio" ? "radio"
          : "button");

    var name = extractPrimaryName(el, role, isCardContainer);
    if (!name && role !== "textbox" && role !== "searchbox" && role !== "combobox") continue;

    var disabled = Boolean(el.disabled) || el.getAttribute("aria-disabled") === "true";
    var rawVal = typeof el.value === "string" ? el.value : "";
    var domRefKey = "v" + sId + "_" + (++regSeq);
    registry[domRefKey] = el; globalThis.__vexDomRegistry.identities[domRefKey]=identity(el);

    if (isCardContainer && !enclosingCard) {
      capturedCardRoots.push(el);
      cardNameMap.set(el, name);
    }
    var parentCardName = enclosingCard ? (cardNameMap.get(enclosingCard) || "") : "";
    var insideModal = modalDialogs.some(function (d) { return d.contains(el); });
    var inNavFooter = isInsideNavOrFooter(el);

    var rec = {
      domRefKey: domRefKey, options:choices(el)?.map(o=>({label:o.label,disabled:o.disabled})),selectedIndex:el.selectedIndex,
      role: role,
      tag: tag,
      name: name,
      text: (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 180),
      placeholder: String(el.getAttribute("placeholder") || "").slice(0, 120),
      href: typeof el.href === "string" ? el.href.slice(0, 260) : "",
      password:type==="password",value: type === "password" ? "[REDACTED]" : rawVal.slice(0, 140),
      disabled: disabled,
      visible: true,
      inViewport: inView,
      inShadowRoot: Boolean(frame.inShadow),
      isCard: Boolean(isCardContainer),
      parentCardName: parentCardName,
      insideModal: insideModal,
      inNavOrFooter: inNavFooter,
      partiallyCovered: partiallyCovered,
      hitPoint: hitPoint,
      selected: el.getAttribute("aria-selected") === "true" || Boolean(el.selected),
      rect: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    };

    if (insideModal || (inView && !inNavFooter)) {
      if (inViewportMain.length < 100) inViewportMain.push(rec);
    } else if (!inNavFooter) {
      if (belowFoldMain.length < 70) belowFoldMain.push(rec);
    } else {
      if (navAndFooter.length < 40) navAndFooter.push(rec);
    }
  }

  return inViewportMain.concat(belowFoldMain, navAndFooter).slice(0, ${MAX_ELEMENTS});
}`;

const READONLY_PREPARE_DOM_REF_FN = `function (domRefKey) {
  var key = String(domRefKey || "");
  var reg = globalThis.__vexDomRegistry;
  if (!reg || !reg.nodes || !reg.nodes[key]) {
    return { stale: true, reason: "Element reference expired or missing from current page registry." };
  }
  var el = reg.nodes[key];
  if (!el || el.nodeType !== 1 || !el.isConnected) {
    return { stale: true, reason: "Element is no longer attached to the DOM." };
  }
  ${INPAGE_HIT_HELPERS_SRC}
  if (reg.document!==document || reg.url!==location.href || el.ownerDocument!==document || reg.identities[key]!==identity(el))
    return {stale:true,reason:"Document or target identity changed"};
  var modal=document.querySelector('dialog[open],[aria-modal="true"]');
  if(modal && modal.getClientRects().length && !modal.contains(el)) return {stale:true,reason:"Modal blocks target"};
  var challenge=/verify you are human|complete the captcha|sign in to continue|log in to continue|enter (?:your )?(?:password|otp)|authentication required/i.test(document.body?.innerText||"");
  if(challenge) return {stale:true,reason:"Authentication or CAPTCHA"};
  try {
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  } catch (_e) {
    try { el.scrollIntoView(true); } catch (_e2) {}
  }
  var style = window.getComputedStyle(el);
  var rect = el.getBoundingClientRect();
  var vw = window.innerWidth || 1360;
  var vh = window.innerHeight || 880;
  var visible =
    style.display !== "none" &&
    style.visibility !== "hidden" &&
    parseFloat(style.opacity || "1") > 0 &&
    rect.width >= 2 &&
    rect.height >= 2;
  var probe = visible ? probeHitPoints(el, rect, vw, vh) : { visibleInView: false, hitPoint: null };
  var disabled = el.matches(":disabled") || el.getAttribute("aria-disabled") === "true" || el.getAttribute("aria-hidden") === "true";
  const form=el.form;
  const buttons=form?Array.from(form.elements).filter(x=>x.type==="submit"||x.type==="image"):[];
  const submitBlocked=!!form && (form.method!=="get"||new URL(form.action).origin!==location.origin||form.target&&form.target!=="_self"||buttons.length>1||
    Array.from(form.elements).some(x=>x.type==="password"||x.autocomplete==="one-time-code"||x.autocomplete?.startsWith("cc-"))||
    buttons.some(x=>x.disabled||x.hasAttribute("formaction")||x.hasAttribute("formmethod")||x.hasAttribute("formtarget")||
      !/^(search|find|go)$/i.test((x.getAttribute("aria-label")||x.innerText||x.value||"").trim())));
  return {
    stale: false, submitBlocked, selectedIndex:el.selectedIndex, selectedMatches:el.tagName==="SELECT"&&el.options[el.selectedIndex]?.value===el.value,readOnly:!!el.readOnly, focused: el.getRootNode().activeElement===el,
    visible: Boolean(visible && probe.visibleInView),
    disabled: disabled,
    hitPoint: probe.hitPoint,
    value: typeof el.value === "string" ? el.value.slice(0, 2001) : "",
    rect: {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    },
  };
}`;

// Run the final guard and the single native select change in the same
// isolated-world turn. Refuse stale options rather than searching again.
const SELECT_OPTION_FN = `function(key,index){
  const check=(${READONLY_PREPARE_DOM_REF_FN})(key);
  if(check.stale||!check.visible||check.disabled||!check.hitPoint)return false;
  const el=globalThis.__vexDomRegistry.nodes[key];
  if(!(el instanceof HTMLSelectElement)||el.multiple||el.matches(":disabled")||!el.options[index]||el.options[index].matches(":disabled"))return false;
  el.selectedIndex=index;
  el.dispatchEvent(new Event("input",{bubbles:true,composed:true}));
  if(!el.isConnected||el.selectedIndex!==index)return false;
  el.dispatchEvent(new Event("change",{bubbles:true}));
  return true;
}`;

function sanitizePageString(str, maxLen = 240) {
  if (typeof str !== "string") return "";
  return str
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function assertLoopbackHttpUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw Error(`Unsafe CDP HTTP protocol blocked: ${parsed.protocol}`);
  }
  if (!["127.0.0.1", "localhost", "::1"].includes(parsed.hostname)) {
    throw Error(`Remote CDP host blocked: ${parsed.hostname}`);
  }
  return parsed;
}

function assertLoopbackWsUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "ws:") {
    throw Error(`Unsafe CDP WebSocket protocol blocked: ${parsed.protocol}`);
  }
  if (!["127.0.0.1", "localhost", "::1"].includes(parsed.hostname)) {
    throw Error(`Remote CDP WebSocket host blocked: ${parsed.hostname}`);
  }
  return parsed;
}

function assertIsolatedProfileDir(profileDir) {
  if (typeof profileDir !== "string" || !profileDir.trim()) {
    throw Error("Dedicated VEX browser profile directory is required.");
  }
  const resolved = path.resolve(profileDir);
  const personalBrave = path.resolve(
    os.homedir(),
    "Library",
    "Application Support",
    "BraveSoftware",
    "Brave-Browser",
  );
  const personalChrome = path.resolve(
    os.homedir(),
    "Library",
    "Application Support",
    "Google",
    "Chrome",
  );
  if (
    resolved === personalBrave ||
    resolved.startsWith(personalBrave + path.sep) ||
    resolved === personalChrome ||
    resolved.startsWith(personalChrome + path.sep)
  ) {
    throw Error(
      "Blocked access to personal browser profile. VEX requires an isolated automation profile.",
    );
  }
  return resolved;
}

async function allocateEphemeralLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      server.close((err) => {
        if (err) return reject(err);
        if (!port) return reject(Error("Failed to allocate loopback port."));
        resolve(port);
      });
    });
  });
}

function matchesBrowserUrl(raw, expected) {
  if (!expected) return true;
  if (!URL.canParse(raw)) return false;
  const current = new URL(raw);
  if (!["https:", "http:"].includes(current.protocol)) return false;
  if (URL.canParse(expected)) return current.href === new URL(expected).href;
  if (expected.startsWith("/")) return current.pathname === expected;
  if (expected.includes("."))
    return current.hostname === expected.toLowerCase();
  return current.pathname.split("/").includes(expected);
}

function extractAxProp(axNode, propName) {
  const props = axNode?.properties;
  if (!Array.isArray(props)) return undefined;
  const hit = props.find((p) => p?.name === propName);
  return hit?.value?.value;
}

function scoreElementMatch(el, query, desiredRole = "") {
  if (desiredRole && el.role !== desiredRole) {
    // Allow searchbox/textbox/combobox interchangeable hints when searching inputs
    const inputFamily = new Set(["textbox", "searchbox", "combobox"]);
    if (!(inputFamily.has(desiredRole) && inputFamily.has(el.role))) {
      return -1;
    }
  }
  const q = sanitizePageString(query || "", 160).toLowerCase();
  if (!q) return el.visible && !el.disabled ? 1 : 0;
  const candidates = [
    el.name,
    el.text,
    el.placeholder,
    el.parentCardName ? `${el.parentCardName} ${el.name}` : "",
    el.value === "[REDACTED]" ? "" : el.value,
  ]
    .map((s) => sanitizePageString(s || "", 180).toLowerCase())
    .filter(Boolean);

  let best = -1;
  for (const hay of candidates) {
    if (hay === q) best = Math.max(best, 100);
    else if (hay.startsWith(q)) best = Math.max(best, 80);
    else if (
      new RegExp(`\\b${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(hay)
    )
      best = Math.max(best, 65);
    else if (hay.includes(q)) best = Math.max(best, 45);
    else {
      const tokens = q.split(/\s+/).filter((t) => t.length >= 2);
      if (tokens.length > 0 && tokens.every((t) => hay.includes(t))) {
        best = Math.max(best, 35);
      }
    }
  }
  if (best < 0) return -1;
  if (el.visible && !el.disabled) best += 20;
  if (el.insideModal) best += 8;
  if (el.isCard || el.role === "link") best += 2;
  if (el.inNavOrFooter) best -= 6;
  return best;
}

class BrowserCDPBackend extends EventEmitter {
  constructor({
    profileDir = path.join(os.tmpdir(), "vex-browser-profile-default"),
    browserBinaryPath = "",
    fetchImpl = globalThis.fetch,
    WebSocketImpl = WebSocket,
    spawnFn = spawn,
    execFileFn = execFileAsync,
    allocatePort = allocateEphemeralLoopbackPort,
    fsImpl = fs,
  } = {}) {
    super();
    this.profileDir = assertIsolatedProfileDir(profileDir);
    this.browserBinaryPath = browserBinaryPath;
    this.fetch = fetchImpl;
    this.WebSocketImpl = WebSocketImpl;
    this.spawnFn = spawnFn;
    this.execFileFn = execFileFn;
    this.allocatePort = allocatePort;
    this.fs = fsImpl;

    this.port = 0;
    this.browserPid = null;
    this.childProcess = null;
    this.ws = null;
    this.activeTargetId = null;
    this.nextMsgId = 0;
    this.pending = new Map();
    this.snapshotCounter = 0;
    this.refCounter = 0;
    this.lastSnapshot = null;
    this.closing = false;
  }

  getOwnedPid() {
    if (!this.childProcess || this.childProcess.killed) return null;
    return this.browserPid || null;
  }

  isConnected() {
    return Boolean(this.ws && this.ws.readyState === 1 && this.port > 0);
  }

  resolveBrowserBinary() {
    if (this.browserBinaryPath && this.fs.existsSync(this.browserBinaryPath)) {
      return this.browserBinaryPath;
    }
    const braveInfo = findInstalledMacApp("Brave Browser", this.fs.existsSync);
    if (braveInfo.installed) {
      const bin = path.join(
        braveInfo.appPath,
        "Contents",
        "MacOS",
        "Brave Browser",
      );
      if (this.fs.existsSync(bin)) return bin;
    }
    const chromeInfo = findInstalledMacApp("Google Chrome", this.fs.existsSync);
    if (chromeInfo.installed) {
      const bin = path.join(
        chromeInfo.appPath,
        "Contents",
        "MacOS",
        "Google Chrome",
      );
      if (this.fs.existsSync(bin)) return bin;
    }
    throw Error(
      "No supported Chromium/Brave browser binary found on this Mac.",
    );
  }

  async #fetchJson(pathname) {
    if (!this.port) throw Error("CDP port is not initialized.");
    const url = assertLoopbackHttpUrl(
      `http://127.0.0.1:${this.port}${pathname}`,
    );
    const res = await this.fetch(url.toString(), {
      method: "GET",
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) {
      throw Error(`CDP HTTP ${pathname} failed with ${res.status}`);
    }
    return res.json();
  }

  async #verifyOwningProcess() {
    if (!this.childProcess || this.childProcess.exitCode !== null) {
      throw Error("VEX-managed browser process is not running.");
    }
    if (
      process.platform === "darwin" &&
      this.execFileFn === execFileAsync &&
      this.browserPid
    ) {
      try {
        const { stdout } = await this.execFileFn(
          "lsof",
          ["-nP", `-iTCP:${this.port}`, "-sTCP:LISTEN"],
          { timeout: 1500 },
        );
        const ownsPort = stdout.includes(String(this.browserPid));
        if (!ownsPort) {
          throw Error(
            `CDP port ${this.port} is not owned by VEX browser PID ${this.browserPid}.`,
          );
        }
      } catch (err) {
        if (/not owned by VEX/i.test(err.message)) throw err;
      }
    }
  }

  async ensureStarted({ headless = false, signal } = {}) {
    signal?.throwIfAborted?.();
    if (
      this.isConnected() &&
      this.childProcess &&
      this.childProcess.exitCode === null
    ) {
      return {
        port: this.port,
        pid: this.browserPid,
        targetId: this.activeTargetId,
      };
    }

    await this.close();
    this.closing = false;
    this.fs.mkdirSync(this.profileDir, { recursive: true });
    const bin = this.resolveBrowserBinary();
    const port = await this.allocatePort();
    this.port = port;

    const launchArgs = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${this.profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-sync",
      "--window-size=1360,880",
      ...(headless ? ["--headless=new"] : []),
      "about:blank",
    ];

    const child = this.spawnFn(bin, launchArgs, {
      detached: false,
      stdio: "ignore",
      env: { ...process.env },
    });
    this.childProcess = child;
    this.browserPid = child.pid || null;
    child.once("exit", () => {
      if (this.childProcess === child) {
        this.childProcess = null;
        this.browserPid = null;
        this.#dropWs("Browser exited.");
      }
    });

    const deadline = Date.now() + 9000;
    let readyMeta = null;
    while (Date.now() < deadline) {
      signal?.throwIfAborted?.();
      if (child.exitCode !== null) {
        throw Error(
          `VEX browser exited during startup (code ${child.exitCode}).`,
        );
      }
      try {
        readyMeta = await this.#fetchJson("/json/version");
        if (readyMeta?.webSocketDebuggerUrl) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 120));
    }
    if (!readyMeta?.webSocketDebuggerUrl) {
      await this.close();
      throw Error("Timed out waiting for VEX browser CDP endpoint.");
    }

    await this.#verifyOwningProcess();
    const targets = await this.listTabs();
    const target = targets[0];
    if (!target?.webSocketDebuggerUrl) {
      await this.close();
      throw Error("No inspectable browser page target available.");
    }
    await this.#connectPageWs(target.webSocketDebuggerUrl, target.id, signal);
    return {
      port: this.port,
      pid: this.browserPid,
      targetId: this.activeTargetId,
      browser: readyMeta.Browser || "Brave Browser",
    };
  }

  async listTabs() {
    const raw = await this.#fetchJson("/json/list");
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((t) => t && t.type === "page" && t.webSocketDebuggerUrl)
      .map((t) => ({
        id: String(t.id),
        title: sanitizePageString(t.title || "", 140),
        url: String(t.url || ""),
        webSocketDebuggerUrl: assertLoopbackWsUrl(
          t.webSocketDebuggerUrl,
        ).toString(),
      }));
  }

  async selectTab(targetId, signal) {
    const tabs = await this.listTabs();
    const target = tabs.find((t) => t.id === targetId);
    if (!target) {
      throw Error(`Browser tab ${targetId} not found.`);
    }
    await this.#connectPageWs(target.webSocketDebuggerUrl, target.id, signal);
    try {
      await this.#fetchJson(`/json/activate/${encodeURIComponent(target.id)}`);
    } catch {}
    return target;
  }

  async #connectPageWs(wsUrl, targetId, signal) {
    assertLoopbackWsUrl(wsUrl);
    this.#dropWs("Switching target");
    await new Promise((resolve, reject) => {
      const ws = new this.WebSocketImpl(wsUrl);
      let settled = false;
      const onAbort = () => {
        if (!settled) {
          settled = true;
          try {
            ws.close();
          } catch {}
          reject(Error("Aborted CDP WebSocket connection."));
        }
      };
      signal?.addEventListener?.("abort", onAbort, { once: true });

      ws.once("open", () => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener?.("abort", onAbort);
        this.ws = ws;
        this.activeTargetId = targetId;
        ws.on("message", (buf) => this.#onWsMessage(buf));
        ws.once("close", () => {
          if (this.ws === ws) this.#dropWs("CDP WebSocket closed.");
        });
        resolve();
      });
      ws.once("error", (err) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener?.("abort", onAbort);
        reject(Error(`CDP WebSocket error: ${err?.message || err}`));
      });
    });

    await Promise.all([
      this.send("Page.enable", {}, { signal }),
      this.send("DOM.enable", {}, { signal }),
      this.send("Accessibility.enable", {}, { signal }),
      this.send("Runtime.enable", {}, { signal }),
    ]);
  }

  #onWsMessage(buf) {
    let msg;
    try {
      msg = JSON.parse(String(buf));
    } catch {
      return;
    }
    if (msg.id != null && this.pending.has(msg.id)) {
      const entry = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(
          Error(msg.error.message || `CDP error ${msg.error.code || ""}`),
        );
      } else {
        entry.resolve(msg.result || {});
      }
    } else if (msg.method) {
      if (
        [
          "Page.frameNavigated",
          "Page.navigatedWithinDocument",
          "Runtime.executionContextsCleared",
          "Inspector.targetCrashed",
        ].includes(msg.method)
      ) {
        this.lastSnapshot = null;
        this.worldId = undefined;
      }
      this.emit("cdpEvent", msg);
    }
  }

  #dropWs(reason = "Disconnected") {
    this.lastSnapshot = null;
    this.worldId = undefined;
    const old = this.ws;
    this.ws = null;
    this.activeTargetId = null;
    for (const [id, entry] of this.pending.entries()) {
      this.pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(Error(reason));
    }
    if (old) {
      try {
        old.close();
      } catch {}
    }
  }

  send(
    method,
    params = {},
    { timeoutMs = DEFAULT_CDP_TIMEOUT_MS, signal } = {},
  ) {
    signal?.throwIfAborted?.();
    if (!this.ws || this.ws.readyState !== 1) {
      return Promise.reject(Error("CDP page WebSocket is not connected."));
    }
    const id = ++this.nextMsgId;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          clearTimeout(timer);
          reject(signal.reason || Error("CDP command aborted."));
        }
      };
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          signal?.removeEventListener?.("abort", onAbort);
          reject(Error(`CDP timeout waiting for ${method}`));
        }
      }, timeoutMs);
      signal?.addEventListener?.("abort", onAbort, { once: true });
      this.pending.set(id, {
        resolve: (val) => {
          signal?.removeEventListener?.("abort", onAbort);
          resolve(val);
        },
        reject: (err) => {
          signal?.removeEventListener?.("abort", onAbort);
          reject(err);
        },
        timer,
      });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener?.("abort", onAbort);
        reject(err);
      }
    });
  }

  async #callBoundHelper(fnSrc, signal, args = []) {
    const serializedArgs = args
      .map((v) => {
        if (typeof v === "number" && Number.isFinite(v)) return String(v);
        if (typeof v === "string" && /^v\d+_\d+$/.test(v)) {
          return JSON.stringify(v);
        }
        throw Error("Disallowed argument passed to bound DOM helper.");
      })
      .join(", ");
    const res = await this.send(
      "Runtime.evaluate",
      {
        contextId: this.worldId,
        expression: `(${fnSrc})(${serializedArgs})`,
        returnByValue: true,
        awaitPromise: false,
      },
      { signal },
    );
    return res?.result?.value ?? null;
  }

  async #inspectNode(backendNodeId, signal) {
    try {
      const resolved = await this.send(
        "DOM.resolveNode",
        { backendNodeId },
        { signal, timeoutMs: 2500 },
      );
      const objectId = resolved?.object?.objectId;
      if (!objectId) return null;
      const out = await this.send(
        "Runtime.callFunctionOn",
        {
          objectId,
          functionDeclaration: READONLY_ELEMENT_INSPECT_FN,
          returnByValue: true,
        },
        { signal, timeoutMs: 2500 },
      );
      await this.send("Runtime.releaseObject", { objectId }, { signal }).catch(
        () => {},
      );
      return out?.result?.value || null;
    } catch {
      return null;
    }
  }

  async observePage({ signal, maxElements = MAX_ELEMENTS } = {}) {
    await this.ensureStarted({ signal });
    const socket = this.ws;
    const tabs = await this.listTabs().catch(() => []);
    const { frameTree } = await this.send("Page.getFrameTree", {}, { signal });
    const frame = frameTree?.frame;
    if (frame) {
      const world = await this.send(
        "Page.createIsolatedWorld",
        { frameId: frame.id, worldName: "VEX observation" },
        { signal },
      );
      this.worldId = world.executionContextId;
    }
    const worldId = this.worldId;
    const pageState = (await this.#callBoundHelper(
      READONLY_PAGE_STATE_FN,
      signal,
    ).catch(() => null)) || {
      url: "",
      title: "",
      readyState: "unknown",
      visibleText: "",
      headings: [],
    };

    const snapshotId = ++this.snapshotCounter;
    const elements = [];

    // Pass 1: Single-pass read-only DOM/Shadow/Pointer-Root perception (viewport & below-fold cards without nav starvation).
    const domList = await this.#callBoundHelper(
      READONLY_DOM_INTERACTIVE_FALLBACK_FN,
      signal,
      [snapshotId],
    ).catch(() => []);

    if (Array.isArray(domList)) {
      for (const item of domList) {
        if (elements.length >= maxElements) break;
        const cleanName = sanitizePageString(item.name || "", 160);
        const rect = item.rect || { x: 0, y: 0, width: 0, height: 0 };
        const cx = Math.round(rect.x + rect.width / 2);
        const cy = Math.round(rect.y + rect.height / 2);
        const parentName = sanitizePageString(item.parentCardName || "", 160);

        // If an inner <a href> shares identical card title & location with an outer generic card wrapper, prefer the <a href>.
        const existingSameIdx = elements.findIndex(
          (e) =>
            e.name.toLowerCase() === cleanName.toLowerCase() &&
            Math.abs(e.cx - cx) < 28 &&
            Math.abs(e.cy - cy) < 28,
        );
        if (existingSameIdx !== -1) {
          const prev = elements[existingSameIdx];
          if (!prev.href && item.href) {
            elements.splice(existingSameIdx, 1);
          } else {
            continue;
          }
        } else if (
          parentName &&
          parentName.toLowerCase() === cleanName.toLowerCase()
        ) {
          const outerIdx = elements.findIndex(
            (e) =>
              e.name.toLowerCase() === parentName.toLowerCase() &&
              e.isCard &&
              Math.abs(e.cx - cx) < 80 &&
              Math.abs(e.cy - cy) < 80,
          );
          if (outerIdx !== -1 && !elements[outerIdx].href && item.href) {
            elements.splice(outerIdx, 1);
          } else if (outerIdx !== -1) {
            continue;
          }
        }

        const isSensitive =
          item.password ||
          SENSITIVE_FIELD_RE.test(cleanName) ||
          SENSITIVE_FIELD_RE.test(item.placeholder || "");
        elements.push({
          ref: `e${elements.length + 1}`,
          snapshotId,
          axNodeId: "",
          backendNodeId: null,
          domRefKey: item.domRefKey || "",
          ...(item.options && !isSensitive
            ? { options: item.options, selectedIndex: item.selectedIndex }
            : {}),
          role: item.role || "generic",
          tag: item.tag || "",
          name: cleanName,
          text: sanitizePageString(item.text || "", 160),
          placeholder: sanitizePageString(item.placeholder || "", 120),
          value: isSensitive
            ? "[REDACTED]"
            : sanitizePageString(item.value || "", 140),
          href: item.href || "",
          disabled: Boolean(item.disabled),
          visible: Boolean(item.visible),
          inViewport: item.inViewport !== false,
          inShadowRoot: Boolean(item.inShadowRoot),
          isCard: Boolean(item.isCard),
          parentCardName: parentName,
          insideModal: Boolean(item.insideModal),
          inNavOrFooter: Boolean(item.inNavOrFooter),
          partiallyCovered: Boolean(item.partiallyCovered),
          hitPoint: item.hitPoint || null,
          selected: Boolean(item.selected),
          sensitiveField: isSensitive,
          blockedAction: BLOCKED_ACTION_TEXT_RE.test(cleanName),
          rect,
          cx,
          cy,
        });
      }
    }

    // Pass 2: Supplement & enrich with CDP Accessibility tree nodes not already captured in DOM pass.
    const axRes = await this.send(
      "Accessibility.getFullAXTree",
      {},
      { signal },
    ).catch(() => ({ nodes: [] }));
    const axNodes = Array.isArray(axRes?.nodes) ? axRes.nodes : [];
    const seenBackendIds = new Set();
    const axCandidates = [];
    for (const n of axNodes) {
      if (!n || n.ignored) continue;
      const role = n.role?.value || "";
      if (!INTERACTIVE_AX_ROLES.has(role)) continue;
      if (!n.backendDOMNodeId || seenBackendIds.has(n.backendDOMNodeId))
        continue;
      const name = sanitizePageString(n.name?.value || "", 160);
      const disabled = Boolean(extractAxProp(n, "disabled"));
      const hidden = Boolean(extractAxProp(n, "hidden"));
      seenBackendIds.add(n.backendDOMNodeId);
      axCandidates.push({
        axNodeId: String(n.nodeId || ""),
        backendNodeId: n.backendDOMNodeId,
        role,
        name,
        disabled,
        hidden,
        selected: Boolean(extractAxProp(n, "selected")),
        checked: extractAxProp(n, "checked"),
      });
    }

    const domNameIndex = new Map();
    for (const el of elements) {
      const k = el.name.toLowerCase();
      if (!domNameIndex.has(k)) domNameIndex.set(k, []);
      domNameIndex.get(k).push(el);
    }

    // When DOM pass succeeded, avoid 90 expensive sequential AX RPCs by enriching name matches and inspecting a bounded slice.
    const axInspectCap = elements.length > 0 ? 35 : Math.min(maxElements, 90);
    let inspectedExtraAx = 0;
    for (const cand of axCandidates) {
      if (elements.length >= maxElements) break;
      signal?.throwIfAborted?.();
      const nameLower = cand.name.toLowerCase();
      const existingMatches = nameLower ? domNameIndex.get(nameLower) : null;
      if (existingMatches && existingMatches.length === 1) {
        const match = existingMatches[0];
        if (!match.axNodeId) match.axNodeId = cand.axNodeId;
        if (!match.backendNodeId) match.backendNodeId = cand.backendNodeId;
        if (cand.selected) match.selected = true;
        if (cand.disabled) match.disabled = true;
        continue;
      }
      if (inspectedExtraAx >= axInspectCap) continue;
      inspectedExtraAx++;

      const domMeta = await this.#inspectNode(cand.backendNodeId, signal);
      const visible = domMeta ? Boolean(domMeta.visible) : !cand.hidden;
      const disabled = Boolean(cand.disabled || domMeta?.disabled);
      const rect = domMeta?.rect || { x: 0, y: 0, width: 0, height: 0 };
      const name = sanitizePageString(
        cand.name || domMeta?.label || domMeta?.placeholder || "",
        160,
      );
      if (!name && !["textbox", "searchbox", "combobox"].includes(cand.role)) {
        continue;
      }
      const cx = Math.round(rect.x + rect.width / 2);
      const cy = Math.round(rect.y + rect.height / 2);
      const duplicateDom = elements.some(
        (e) =>
          e.name.toLowerCase() === name.toLowerCase() &&
          Math.abs(e.cx - cx) < 20 &&
          Math.abs(e.cy - cy) < 20,
      );
      if (duplicateDom) continue;

      const isSensitive =
        SENSITIVE_FIELD_RE.test(name) ||
        SENSITIVE_FIELD_RE.test(domMeta?.placeholder || "") ||
        domMeta?.inputType === "password";
      elements.push({
        ref: `e${elements.length + 1}`,
        snapshotId,
        axNodeId: cand.axNodeId,
        backendNodeId: cand.backendNodeId,
        domRefKey: "",
        role: cand.role,
        tag: domMeta?.tag || "",
        name,
        text: sanitizePageString(domMeta?.text || name, 160),
        placeholder: sanitizePageString(domMeta?.placeholder || "", 120),
        value: isSensitive
          ? "[REDACTED]"
          : sanitizePageString(domMeta?.value || "", 140),
        href: domMeta?.href || "",
        disabled,
        visible,
        inViewport: Boolean(
          visible &&
          rect.y >= 0 &&
          rect.y < Number(pageState.viewportHeight || 880),
        ),
        inShadowRoot: false,
        isCard: false,
        parentCardName: "",
        insideModal: false,
        inNavOrFooter: false,
        partiallyCovered: Boolean(domMeta?.partiallyCovered),
        hitPoint: domMeta?.hitPoint || null,
        selected: Boolean(cand.selected || domMeta?.selected),
        sensitiveField: isSensitive,
        blockedAction: BLOCKED_ACTION_TEXT_RE.test(name),
        rect,
        cx,
        cy,
      });
    }

    // Priority sort: modal -> in-viewport main -> below-fold main -> nav/footer.
    const vh = Number(pageState.viewportHeight || 880);
    const tier = (e) => {
      if (e.insideModal) return 0;
      const inView =
        e.visible && (e.inViewport || (e.rect.y >= 0 && e.rect.y < vh));
      if (inView && !e.inNavOrFooter) return 1;
      if (!e.inNavOrFooter) return 2;
      return 3;
    };
    elements.sort((a, b) => tier(a) - tier(b));
    elements.forEach((el) => {
      el.ref = `e${++this.refCounter}`;
    });

    const cleanVisibleText = sanitizePageString(
      pageState.visibleText || "",
      MAX_TEXT_CHARS,
    );
    const captchaDetected =
      /\b(?:sign in to continue|log in to continue|authentication required|enter (?:your )?(?:password|otp)|verify you are human|confirm you are human|i'm not a robot|i am not a robot|complete the captcha|solve the captcha|cloudflare\b.*?\b(?:checking|security|ray id|challenge)|turnstile)\b/i.test(
        cleanVisibleText,
      );

    const snapshot = {
      snapshotId,
      backend: "browser_cdp",
      activeTargetId: this.activeTargetId,
      browserPid: this.browserPid,
      frameId: frame?.id,
      loaderId: frame?.loaderId,
      worldId,
      tabCount: tabs.length,
      tabs: tabs.map(({ id, title, url }) => ({ id, title, url })),
      url: String(pageState.url || ""),
      title: sanitizePageString(pageState.title || "", 200),
      readyState: String(pageState.readyState || "complete"),
      viewportWidth: Number(pageState.viewportWidth || 1360),
      viewportHeight: Number(pageState.viewportHeight || 880),
      headings: Array.isArray(pageState.headings)
        ? pageState.headings
            .map((h) => sanitizePageString(h, 160))
            .filter(Boolean)
        : [],
      visibleText: cleanVisibleText,
      captchaDetected,
      elements,
    };
    if (
      socket !== this.ws ||
      worldId !== this.worldId ||
      snapshotId !== this.snapshotCounter
    )
      throw Error("Blocked: observation became stale");
    this.lastSnapshot = snapshot;
    return snapshot;
  }

  findElements({
    query = "",
    role = "",
    includeDisabled = false,
    includeHidden = false,
    requireUnique = false,
    snapshot = null,
  } = {}) {
    const snap = snapshot || this.lastSnapshot;
    if (!snap || !Array.isArray(snap.elements)) return [];
    const scored = [];
    for (const el of snap.elements) {
      if (!includeHidden && !el.visible) continue;
      if (!includeDisabled && el.disabled) continue;
      const score = scoreElementMatch(el, query, role);
      if (score >= 0) {
        scored.push({ ...el, score });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    const topScore = scored[0]?.score;
    const topTieCount =
      topScore != null
        ? scored.filter((item) => item.score === topScore).length
        : 0;
    const annotated = scored.map((item) => ({
      ...item,
      ambiguous: topTieCount > 1 && item.score === topScore,
      ambiguityCount: item.score === topScore ? topTieCount : 1,
    }));
    if (requireUnique && topTieCount > 1 && query) {
      throw Error(
        `Ambiguous target "${query}": ${topTieCount} equally ranked elements match.`,
      );
    }
    return annotated;
  }

  async #resolveTargetElement({
    ref,
    snapshotId = null,
    query = "",
    role = "",
    requireUnique = false,
    signal,
  } = {}) {
    const snap = this.lastSnapshot || (await this.observePage({ signal }));
    if (
      snapshotId != null &&
      snap &&
      Number(snapshotId) !== Number(snap.snapshotId)
    ) {
      throw Error(
        `Target "${ref || query || "element"}" became stale after navigation or DOM refresh (snapshot ${snapshotId} vs current ${snap.snapshotId}).`,
      );
    }
    let el = null;
    if (ref) {
      el = snap.elements.find((item) => item.ref === ref) || null;
    } else if (query || role) {
      const hits = this.findElements({
        query,
        role,
        includeDisabled: true,
        includeHidden: true,
        snapshot: snap,
      });
      const actionable = hits.filter((h) => h.visible && !h.disabled);
      if (actionable.length > 1)
        throw Error("Ambiguous target: multiple plausible matches");
      el = actionable[0] || hits[0] || null;
    }
    if (!el) {
      throw Error(
        `Element not found on page (${ref || query || role || "unspecified"}).`,
      );
    }
    if (
      ref &&
      query &&
      !this.findElements({
        query,
        role,
        snapshot: snap,
        includeDisabled: true,
        includeHidden: true,
      }).some((hit) => hit.ref === ref)
    )
      throw Error("Blocked: reference does not match request");
    if (snap.captchaDetected) throw Error("Blocked: CAPTCHA");
    if (
      snap.elements.some(
        (other) =>
          other.ref !== el.ref &&
          other.visible &&
          !other.disabled &&
          other.name.trim().toLowerCase() === el.name.trim().toLowerCase() &&
          other.role === el.role &&
          other.insideModal === el.insideModal,
      )
    )
      throw Error("Ambiguous target: duplicate label");
    if (!el.visible) {
      throw Error(
        `Element "${el.name || el.ref}" is hidden and cannot be interacted with.`,
      );
    }
    if (el.disabled) {
      throw Error(
        `Element "${el.name || el.ref}" is disabled and cannot be clicked.`,
      );
    }
    if (
      el.blockedAction ||
      (el.sensitiveField && !["textbox", "searchbox"].includes(el.role))
    ) {
      throw Error(
        `Blocked unsafe booking/payment element "${el.name || el.ref}". User approval required.`,
      );
    }
    return { el, snapshot: snap };
  }

  async #refreshCoords(el, signal, focus = false) {
    const snap = this.lastSnapshot;
    const stale = () => Error("Blocked: target became stale or intercepted");
    if (
      !snap ||
      snap.snapshotId !== el.snapshotId ||
      snap.activeTargetId !== this.activeTargetId ||
      snap.browserPid !== this.browserPid ||
      !this.isConnected()
    )
      throw stale();
    if (snap.frameId) {
      const { frameTree } = await this.send(
        "Page.getFrameTree",
        {},
        { signal },
      );
      const frame = frameTree?.frame;
      if (
        frame?.id !== snap.frameId ||
        frame.loaderId !== snap.loaderId ||
        frame.url + (frame.urlFragment || "") !== snap.url ||
        snap.worldId !== this.worldId
      )
        throw stale();
    }
    if (!el.domRefKey) throw stale();
    const prep = await this.#callBoundHelper(
      READONLY_PREPARE_DOM_REF_FN,
      signal,
      [el.domRefKey],
    );
    if (
      snap !== this.lastSnapshot ||
      !prep?.visible ||
      prep.disabled ||
      prep.stale ||
      !prep.hitPoint ||
      (focus && !prep.focused)
    )
      throw stale();
    return {
      cx: prep.hitPoint.x,
      cy: prep.hitPoint.y,
      value: prep.value,
      selectedIndex: prep.selectedIndex,
      selectedMatches: prep.selectedMatches,
      readOnly: prep.readOnly,
      submitBlocked: prep.submitBlocked,
    };
  }

  async #point(el, signal) {
    const { cx, cy } = await this.#refreshCoords(el, signal);
    await this.send(
      "Input.dispatchMouseEvent",
      { type: "mouseMoved", x: cx, y: cy },
      { signal },
    );
    const live = await this.#refreshCoords(el, signal);
    if (live.cx !== cx || live.cy !== cy)
      throw Error("Blocked: target moved during hover");
    const point = { x: cx, y: cy, button: "left", clickCount: 1 };
    // Queue both halves in transport order before yielding to cancellation.
    await Promise.all(
      ["mousePressed", "mouseReleased"].map((type) =>
        this.send("Input.dispatchMouseEvent", { ...point, type }, { signal }),
      ),
    );
    return { cx, cy };
  }

  async navigate(
    rawUrl,
    { timeoutMs = 12000, waitForText = "", signal, boundSnapshot } = {},
  ) {
    const cleanUrl = validateUrl(rawUrl);
    await this.ensureStarted({ signal });
    const before = this.lastSnapshot || (await this.observePage({ signal }));

    if (boundSnapshot) {
      const { frameTree } = await this.send(
        "Page.getFrameTree",
        {},
        { signal },
      );
      const frame = frameTree?.frame;
      if (
        boundSnapshot !== this.lastSnapshot ||
        boundSnapshot.browserPid !== this.browserPid ||
        boundSnapshot.activeTargetId !== this.activeTargetId ||
        frame?.id !== boundSnapshot.frameId ||
        frame?.loaderId !== boundSnapshot.loaderId ||
        frame?.url !== boundSnapshot.url
      )
        throw Error("Blocked: navigation scope changed before delivery.");
      signal?.throwIfAborted();
    }

    const receipt = await this.send(
      "Page.navigate",
      { url: cleanUrl },
      { signal, timeoutMs },
    );
    if (receipt.errorText || receipt.isDownload)
      throw Error("Blocked: navigation failed or became a download");
    const deadline = Date.now() + timeoutMs;
    let after;
    while (Date.now() < deadline) {
      after = await this.observePage({ signal }).catch((error) => {
        if (!/observation became stale|Cannot find context/.test(error.message))
          throw error;
        return null;
      });
      if (!after) {
        await new Promise((r) => setTimeout(r, 50));
        continue;
      }
      signal?.throwIfAborted?.();
      const loaded =
        after.readyState === "complete" || after.readyState === "interactive";
      const textReady =
        !waitForText ||
        after.visibleText.toLowerCase().includes(waitForText.toLowerCase());
      if (
        after.activeTargetId !== before.activeTargetId ||
        after.browserPid !== before.browserPid
      )
        throw Error("Blocked: navigation target changed");
      const committed =
        (!receipt.loaderId || receipt.loaderId === after.loaderId) &&
        (!receipt.frameId || receipt.frameId === after.frameId);
      if (
        committed &&
        loaded &&
        after.url === cleanUrl &&
        (textReady || after.captchaDetected)
      ) {
        return {
          url: after.url,
          title: after.title,
          changed: after.url !== before.url || after.title !== before.title,
          captchaDetected: after.captchaDetected,
          snapshot: after,
          navigationVerified: true,
        };
      }
      if (
        committed &&
        loaded &&
        receipt.loaderId &&
        after.url &&
        after.url !== cleanUrl
      )
        throw Error("Blocked: unexpected navigation destination");
      await new Promise((r) => setTimeout(r, 300));
    }
    throw Error(
      "Blocked: navigation destination or expected content not verified",
    );
  }

  // Numeric selection is resolved from the bound snapshot. Page and model
  // strings never become executable code. No popup or untargeted Enter.
  async selectOption({ ref, snapshotId, option, signal }) {
    signal?.throwIfAborted();
    if (
      !ref ||
      snapshotId == null ||
      typeof option !== "string" ||
      !option.trim()
    )
      throw Error("Blocked: selection requires a bound choice");
    const {
      el,
      snapshot: { url: liveUrl, loaderId: loader, activeTargetId: tab },
    } = await this.#resolveTargetElement({ ref, snapshotId, signal });
    if (
      el.tag !== "select" ||
      !el.options ||
      el.sensitiveField ||
      !this.worldId
    )
      throw Error("Blocked: unsupported or sensitive dropdown");
    const choices = el.options.filter((o) => o.label === option.trim());
    if (
      choices.length !== 1 ||
      choices[0].disabled ||
      BLOCKED_ACTION_TEXT_RE.test(option) ||
      SENSITIVE_FIELD_RE.test(option)
    )
      throw Error("Blocked: ambiguous, disabled or sensitive option");
    const index = el.options.indexOf(choices[0]);
    const live = await this.#refreshCoords(el, signal);
    if (live.selectedIndex !== index) {
      const changed = await this.#callBoundHelper(SELECT_OPTION_FN, signal, [
        el.domRefKey,
        index,
      ]);
      if (!changed) throw Error("Blocked: dropdown changed before selection");
    }
    await new Promise((r) => setTimeout(r, 200));
    const check = await this.#refreshCoords(el, signal);
    if (check.selectedIndex !== index || !check.selectedMatches)
      throw Error("Blocked: dropdown value not retained");
    const snapshot = await this.observePage({ signal });
    const retained = snapshot.elements.filter(
      (e) => e.tag === "select" && e.name === el.name && e.visible,
    );
    if (
      snapshot.captchaDetected ||
      snapshot.url !== liveUrl ||
      snapshot.loaderId !== loader ||
      snapshot.activeTargetId !== tab ||
      retained.length !== 1 ||
      retained[0].options?.[retained[0].selectedIndex]?.label !== option.trim()
    )
      throw Error("Blocked: selection not confirmed on fresh observation");
    return { option: choices[0].label, valueVerified: true, snapshot };
  }

  async clickElement({
    ref,
    snapshotId = null,
    query = "",
    role = "",
    requireUnique = !ref && Boolean(query),
    signal,
  } = {}) {
    await this.ensureStarted({ signal });
    const { el, snapshot: before } = await this.#resolveTargetElement({
      ref,
      snapshotId,
      query,
      role,
      requireUnique,
      signal,
    });
    if (el.tag === "select" || el.sensitiveField)
      throw Error("Blocked: use a verified non-sensitive option");
    const { cx, cy } = await this.#point(el, signal);
    await new Promise((r) => setTimeout(r, 450));
    const after = await this.observePage({ signal });
    const urlChanged = after.url !== before.url;
    const titleChanged = after.title !== before.title;
    const textChanged = after.visibleText !== before.visibleText;
    const elementsChanged = after.elements.length !== before.elements.length;

    return {
      clicked: el.name || el.ref,
      role: el.role,
      coords: { x: cx, y: cy },
      urlChanged,
      titleChanged,
      textChanged,
      changed: urlChanged || titleChanged || textChanged || elementsChanged,
      snapshot: after,
    };
  }

  async #keyPair(down, signal) {
    const { text, commands, ...up } = down;
    signal?.throwIfAborted();
    await Promise.all(
      [down, { ...up, type: "keyUp" }].map((event) =>
        this.send("Input.dispatchKeyEvent", event, { signal }),
      ),
    );
  }

  async enterText({
    ref,
    snapshotId = null,
    query = "",
    role = "",
    text,
    submit = false,
    clearFirst = true,
    signal,
  } = {}) {
    if (typeof text !== "string" || !text.length) {
      throw Error("Non-empty text is required for enterText.");
    }
    await this.ensureStarted({ signal });
    const { el, snapshot: before } = await this.#resolveTargetElement({
      ref,
      snapshotId,
      query,
      role: role || (!ref ? "textbox" : ""),
      signal,
    });
    if (el.sensitiveField) {
      throw Error(
        `Blocked typing into sensitive field "${el.name || el.ref}". User must enter credentials manually.`,
      );
    }
    if (!["input", "textarea"].includes(el.tag))
      throw Error("Blocked: text requires an editable target");
    const original = await this.#refreshCoords(el, signal);
    if (
      submit &&
      (original.submitBlocked ||
        el.tag !== "input" ||
        !(el.role === "searchbox" || /\b(search|find)\b/i.test(el.name)))
    )
      throw Error("Blocked: unverified search submission target");
    if (original.readOnly) throw Error("Blocked: read-only input");
    await this.#point(el, signal);
    await this.#refreshCoords(el, signal, true);
    if (
      clearFirst &&
      (el.tag === "input" || el.tag === "textarea" || !el.tag)
    ) {
      const mod = process.platform === "darwin" ? 4 : 2;
      await this.#keyPair(
        {
          type: "keyDown",
          modifiers: mod,
          key: "a",
          code: "KeyA",
          windowsVirtualKeyCode: 65,
          commands: ["selectAll"],
        },
        signal,
      );
      await this.#refreshCoords(el, signal, true);
      await this.#keyPair(
        {
          type: "keyDown",
          key: "Backspace",
          code: "Backspace",
          windowsVirtualKeyCode: 8,
        },
        signal,
      );
    }
    await this.#refreshCoords(el, signal, true);
    await this.send("Input.insertText", { text }, { signal });

    const expectedValue = clearFirst ? text : original.value + text;
    const verifyValue = async () => {
      const live = await this.#refreshCoords(el, signal, true);
      if (submit && live.submitBlocked)
        throw Error("Blocked: submit control changed");
      if (live.value !== expectedValue)
        throw Error("Blocked: input value not retained");
    };
    await verifyValue();
    if (submit) {
      await new Promise((r) => setTimeout(r, 120));
      await verifyValue();
      await this.#keyPair(
        {
          type: "keyDown",
          key: "Enter",
          code: "Enter",
          windowsVirtualKeyCode: 13,
          text: "\r",
        },
        signal,
      );
      await new Promise((r) => setTimeout(r, 1200));
    } else {
      await new Promise((r) => setTimeout(r, 450));
    }

    if (!submit) await verifyValue();
    const after = await this.observePage({ signal });
    return {
      target: el.name || el.ref,
      entered: text,
      valueVerified: true,
      submitAttempted: Boolean(submit),
      submitted: null,
      urlChanged: after.url !== before.url,
      snapshot: after,
    };
  }

  async pressKey(rawKey, { signal } = {}) {
    await this.ensureStarted({ signal });
    const before = this.lastSnapshot || (await this.observePage({ signal }));
    const keyMap = {
      enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
      return: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
      escape: { key: "Escape", code: "Escape", vk: 27 },
      tab: { key: "Tab", code: "Tab", vk: 9 },
      backspace: { key: "Backspace", code: "Backspace", vk: 8 },
      down: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
      up: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
      left: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
      right: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
      space: { key: " ", code: "Space", vk: 32, text: " " },
    };
    const spec =
      keyMap[
        String(rawKey || "")
          .trim()
          .toLowerCase()
      ];
    if (!spec) {
      throw Error(`Unsupported browser key "${rawKey}".`);
    }
    if (before.captchaDetected || ["Enter", " "].includes(spec.key))
      throw Error("Blocked: activation needs a verified target");
    await this.#keyPair(
      {
        type: "rawKeyDown",
        key: spec.key,
        code: spec.code,
        windowsVirtualKeyCode: spec.vk,
        ...(spec.text ? { text: spec.text } : {}),
      },
      signal,
    );
    await new Promise((r) => setTimeout(r, 350));
    const after = await this.observePage({ signal });
    return {
      key: spec.key,
      changed:
        after.url !== before.url || after.visibleText !== before.visibleText,
      snapshot: after,
    };
  }

  async scroll(dy = 450, { signal } = {}) {
    await this.ensureStarted({ signal });
    const before = this.lastSnapshot || (await this.observePage({ signal }));
    const x = Math.round((before.viewportWidth || 1360) / 2);
    const y = Math.round((before.viewportHeight || 880) / 2);
    await this.send(
      "Input.dispatchMouseEvent",
      { type: "mouseWheel", x, y, deltaX: 0, deltaY: Number(dy) || 450 },
      { signal },
    );
    await new Promise((r) => setTimeout(r, 300));
    const after = await this.observePage({ signal });
    return {
      dy,
      changed: after.visibleText !== before.visibleText,
      snapshot: after,
    };
  }

  async waitForState({
    text = "",
    urlContains = "",
    role = "",
    timeoutMs = 8000,
    signal,
  } = {}) {
    await this.ensureStarted({ signal });
    const deadline = Date.now() + Math.min(15000, Math.max(300, timeoutMs));
    let snap = await this.observePage({ signal });
    while (Date.now() < deadline) {
      signal?.throwIfAborted?.();
      const textOk =
        !text || snap.visibleText.toLowerCase().includes(text.toLowerCase());
      const urlOk = matchesBrowserUrl(snap.url, urlContains);
      const roleOk =
        !role ||
        this.findElements({ query: text, role, snapshot: snap }).length > 0;
      if (textOk && urlOk && roleOk) {
        return { matched: true, snapshot: snap };
      }
      await new Promise((r) => setTimeout(r, 250));
      snap = await this.observePage({ signal });
    }
    return { matched: false, snapshot: snap };
  }

  async close() {
    this.closing = true;
    const ws = this.ws;
    if (ws && ws.readyState === 1) {
      await this.send("Browser.close", {}, { timeoutMs: 1200 }).catch(() => {});
    }
    this.#dropWs("Browser CDP backend closed.");
    const child = this.childProcess;
    this.childProcess = null;
    this.browserPid = null;
    this.port = 0;
    if (child && child.exitCode === null) {
      try {
        child.kill("SIGTERM");
      } catch {}
      await new Promise((r) => setTimeout(r, 250));
      if (child.exitCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {}
      }
    }
    try {
      const dap = path.join(this.profileDir, "DevToolsActivePort");
      if (this.fs.existsSync(dap)) this.fs.unlinkSync(dap);
    } catch {}
  }
}

module.exports = {
  matchesBrowserUrl,
  BrowserCDPBackend,
  assertLoopbackHttpUrl,
  assertLoopbackWsUrl,
  assertIsolatedProfileDir,
  allocateEphemeralLoopbackPort,
  sanitizePageString,
  scoreElementMatch,
  validateUrl,
};
