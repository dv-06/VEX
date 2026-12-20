const { matchesBrowserUrl } = require("./browser-cdp");
const { controlMap } = require("../controls/map");

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function findUniqueOcrBox(words, query, frameSize) {
  const cleanQuery = normalizeText(query);
  if (!cleanQuery || !Array.isArray(words) || !words.length) return null;
  const width = frameSize?.width || 1470;
  const height = frameSize?.height || 956;

  // Group into lines or scan sequential word spans matching query tokens
  const lines = [];
  let current = [];
  for (const w of words) {
    const t = String(w?.text || "").trim();
    if (t) current.push(w);
    if (w?.flags & 2) {
      if (current.length) lines.push(current);
      current = [];
    }
  }
  if (current.length) lines.push(current);

  const hits = [];
  for (const line of lines) {
    const joined = normalizeText(line.map((w) => w.text).join(" "));
    if (!joined) continue;
    if (joined === cleanQuery || joined.includes(cleanQuery)) {
      // Narrow down to matching sub-span if line is longer than query
      const qTokens = cleanQuery.split(" ");
      let span = line;
      if (qTokens.length > 0 && line.length > qTokens.length) {
        for (let i = 0; i <= line.length - qTokens.length; i++) {
          const slice = line.slice(i, i + qTokens.length);
          const sliceNorm = normalizeText(slice.map((w) => w.text).join(" "));
          if (sliceNorm.includes(cleanQuery)) {
            span = slice;
            break;
          }
        }
      }
      const rects = span.map((w) => w.rect).filter(Boolean);
      if (!rects.length) continue;
      const x = Math.round(
        (500 *
          (Math.min(...rects.map((r) => r.left)) +
            Math.max(...rects.map((r) => r.right)))) /
          width,
      );
      const y = Math.round(
        (500 *
          (Math.min(...rects.map((r) => r.top)) +
            Math.max(...rects.map((r) => r.bottom)))) /
          height,
      );
      if (x >= 0 && x <= 1000 && y >= 0 && y <= 1000) {
        hits.push({
          text: span.map((w) => w.text).join(" "),
          x,
          y,
          exact: joined === cleanQuery,
        });
      }
    }
  }
  if (!hits.length) return null;
  const exactHits = hits.filter((h) => h.exact);
  if (exactHits.length === 1) return exactHits[0];
  return hits.length === 1 ? hits[0] : null;
}

function browserObservation(pageSnap) {
  return {
    backend: "browser_cdp",
    frontmostApp: "Brave Browser",
    url: pageSnap.url,
    title: pageSnap.title,
    readyState: pageSnap.readyState,
    tabCount: pageSnap.tabCount,
    headings: pageSnap.headings,
    visibleText: pageSnap.visibleText,
    ocrText: pageSnap.visibleText,
    axControlCount: pageSnap.elements.length,
    axControls: pageSnap.elements,
    elements: pageSnap.elements,
    captchaDetected: pageSnap.captchaDetected,
    screenCaptured: false,
    visionSummary: "",
    verified: false,
    snapshotId: pageSnap.snapshotId,
    activeTargetId: pageSnap.activeTargetId,
    frameId: pageSnap.frameId,
    loaderId: pageSnap.loaderId,
    browserPid: pageSnap.browserPid,
  };
}
class CapabilityRouter {
  constructor({
    browserCdp = null,
    observer = null,
    getControlMap = null,
    runDesktopStep = null,
    readAccessibility = null,
    getBounds = () => ({ x: 0, y: 0, width: 1470, height: 956 }),
    getFrontmostApp = async () => "",
  } = {}) {
    this.browserCdp = browserCdp;
    this.observer = observer;
    this.getControlMap = getControlMap;
    this.runDesktopStep = runDesktopStep;
    this.readAccessibility = readAccessibility;
    this.getBounds = getBounds;
    this.getFrontmostApp = getFrontmostApp;
  }

  hasBrowserBackend() {
    return Boolean(this.browserCdp);
  }

  #useBrowser(context) {
    if (context?.backend === "browser" && !this.browserCdp)
      throw Error("Blocked: browser unavailable");
    return Boolean(this.browserCdp && context?.backend === "browser");
  }

  async observe(
    context,
    {
      needVision = false,
      needOcr = false,
      query = "",
      reason = "",
      signal,
    } = {},
  ) {
    signal?.throwIfAborted?.();
    if (this.#useBrowser(context)) {
      const pageSnap = await this.browserCdp.observePage({ signal });
      context.activeApp = "Brave Browser";
      context.lastBrowserSnapshot = pageSnap;
      const obs = browserObservation(pageSnap);
      if (needVision && this.observer) {
        const visualObs = await this.observer
          .observe({ needVision: true, needOcr: false, query, reason, signal })
          .catch(() => null);
        if (visualObs) {
          obs.screenCaptured = visualObs.screenCaptured;
          obs.visionSummary = visualObs.visionSummary;
          if (visualObs.captchaDetected) obs.captchaDetected = true;
        }
      }
      context.lastObservation = obs;
      return obs;
    }

    // Native accessibility and screen evidence
    let axControls = [];
    if (this.readAccessibility) {
      const rawSnap = await this.readAccessibility({
        includeInputs: true,
        signal,
      }).catch(() => null);
      const bounds = this.getBounds();
      if (rawSnap && bounds) {
        axControls = controlMap(rawSnap, bounds, { includeInputs: true });
      }
    } else if (this.getControlMap) {
      axControls = (await this.getControlMap().catch(() => [])) || [];
    }

    if (this.observer) {
      const obs = await this.observer.observe({
        needVision,
        needOcr: needOcr || axControls.length === 0,
        query,
        reason,
        signal,
      });
      if (axControls.length > (obs.axControlCount || 0)) {
        obs.axControls = axControls.map((c) => ({
          role: c.role,
          name: c.name,
          x: c.x,
          y: c.y,
        }));
        obs.axControlCount = axControls.length;
      }
      obs.backend = axControls.length > 0 ? "native_ax" : "visual";
      obs.visibleText = obs.ocrText || "";
      obs.elements = obs.axControls.map((c, idx) => ({
        ref: `ax${idx + 1}`,
        role: c.role,
        name: c.name,
        visible: true,
        disabled: false,
        cx: c.x,
        cy: c.y,
      }));
      context.lastObservation = obs;
      return obs;
    }

    const frontmostApp = await this.getFrontmostApp().catch(() => "");
    const fallback = {
      backend: axControls.length > 0 ? "native_ax" : "visual",
      frontmostApp,
      axControlCount: axControls.length,
      axControls,
      elements: axControls,
      visibleText: "",
      ocrText: "",
      verified: axControls.length > 0,
    };
    context.lastObservation = fallback;
    return fallback;
  }

  async navigate(context, { url, waitForText = "" }, signal) {
    if (!this.browserCdp) {
      throw Error("Browser CDP backend is not initialized.");
    }
    context.backend = "browser";
    context.activeApp = "Brave Browser";
    context.requestedUrl = url;
    const nav = await this.browserCdp.navigate(url, {
      waitForText,
      signal,
      ...(context.skill?.id === "navigate"
        ? { boundSnapshot: context.lastBrowserSnapshot }
        : {}),
    });
    const obs = {
      backend: "browser_cdp",
      frontmostApp: "Brave Browser",
      url: nav.url,
      title: nav.title,
      readyState: nav.snapshot.readyState,
      headings: nav.snapshot.headings,
      visibleText: nav.snapshot.visibleText,
      ocrText: nav.snapshot.visibleText,
      axControlCount: nav.snapshot.elements.length,
      elements: nav.snapshot.elements,
      captchaDetected: nav.captchaDetected,
      verified: false,
    };
    context.lastObservation = obs;
    context.lastBrowserSnapshot = nav.snapshot;
    if (obs.captchaDetected) {
      throw Error(
        "Paused: Automated verification/CAPTCHA detected on screen. Complete it manually in the browser, then retry.",
      );
    }
    return {
      outcome: `Navigated to ${nav.url} (${nav.title || "loaded"})`,
      activeApp: "Brave Browser",
      observation: obs,
    };
  }

  async findElement(context, { query = "", role = "" }, signal) {
    if (this.#useBrowser(context)) {
      const snap =
        this.browserCdp.lastSnapshot ||
        (await this.browserCdp.observePage({ signal }));
      const matches = this.browserCdp.findElements({
        query,
        role,
        snapshot: snap,
      });
      if (matches.length) {
        return {
          backend: "browser_cdp",
          found: true,
          elements: matches.slice(0, 8),
          outcome: `Found ${matches.length} matching control(s): ${matches[0].role} "${matches[0].name}" (${matches[0].ref})`,
        };
      }
      // Fallback to visual OCR discovery when DOM/AX lacks a match
      if (this.observer) {
        const vis = await this.observer.observe({
          needVision: false,
          needOcr: true,
          query,
          signal,
        });
        const box = findUniqueOcrBox(vis.ocrWords, query, vis.ocrFrameSize);
        if (box) {
          return {
            backend: "visual",
            found: true,
            elements: [
              {
                ref: "vis1",
                role: role || "text",
                name: box.text,
                cx: box.x,
                cy: box.y,
                visible: true,
                disabled: false,
              },
            ],
            outcome: `Located visual label "${box.text}" at (${box.x}, ${box.y})`,
            observation: vis,
          };
        }
      }
      return {
        backend: "browser_cdp",
        found: false,
        elements: [],
        outcome: `No visible enabled element matched "${query || role}" on page.`,
      };
    }

    // Native AX -> Visual fallback
    const controls = (await this.getControlMap?.().catch(() => [])) || [];
    const qNorm = normalizeText(query);
    const axHits = controls.filter(
      (c) =>
        (!role || c.role === role) &&
        (!qNorm || normalizeText(c.name).includes(qNorm)),
    );
    if (axHits.length) {
      return {
        backend: "native_ax",
        found: true,
        elements: axHits,
        outcome: `Found AX control "${axHits[0].name}" (${axHits[0].role})`,
      };
    }
    if (this.observer) {
      const vis = await this.observer.observe({
        needVision: false,
        needOcr: true,
        query,
        signal,
      });
      const box = findUniqueOcrBox(vis.ocrWords, query, vis.ocrFrameSize);
      if (box) {
        return {
          backend: "visual",
          found: true,
          elements: [
            {
              ref: "vis1",
              role: role || "text",
              name: box.text,
              cx: box.x,
              cy: box.y,
            },
          ],
          outcome: `Located visual label "${box.text}"`,
          observation: vis,
        };
      }
    }
    return {
      backend: "native_ax",
      found: false,
      elements: [],
      outcome: `Could not locate "${query || role}".`,
    };
  }

  async readVisibleText(context, { query = "" } = {}, signal) {
    const obs = await this.observe(context, {
      needVision: false,
      needOcr: !this.#useBrowser(context),
      query,
      signal,
    });
    const text = obs.visibleText || obs.ocrText || "";
    const matched = !query || text.toLowerCase().includes(query.toLowerCase());
    return {
      backend: obs.backend,
      matched,
      text: text.slice(0, 2000),
      outcome: query
        ? matched
          ? `Visible text contains "${query}"`
          : `Text "${query}" not visible on current screen`
        : `Read ${text.length} characters of visible text`,
      observation: obs,
    };
  }

  async clickElement(context, { ref = "", query = "", role = "" }, signal) {
    if (this.#useBrowser(context)) {
      const res = await this.browserCdp.clickElement({
        snapshotId: context.lastBrowserSnapshot?.snapshotId,
        ref,
        query,
        role,
        signal,
      });
      const obs = {
        backend: "browser_cdp",
        frontmostApp: "Brave Browser",
        url: res.snapshot.url,
        title: res.snapshot.title,
        readyState: res.snapshot.readyState,
        headings: res.snapshot.headings,
        visibleText: res.snapshot.visibleText,
        ocrText: res.snapshot.visibleText,
        axControlCount: res.snapshot.elements.length,
        elements: res.snapshot.elements,
        captchaDetected: res.snapshot.captchaDetected,
        verified: false,
      };
      context.lastObservation = obs;
      context.lastBrowserSnapshot = res.snapshot;
      return {
        backend: "browser_cdp",
        clicked: res.clicked,
        changed: res.changed,
        urlChanged: res.urlChanged,
        titleChanged: res.titleChanged,
        outcome: `Clicked "${res.clicked}" (${res.role})${res.urlChanged ? ` -> ${res.snapshot.url}` : res.changed ? " (page updated)" : " (no visible change)"}`,
        observation: obs,
      };
    }

    // Native macOS AX click
    const controls = (await this.getControlMap?.().catch(() => [])) || [];
    const qNorm = normalizeText(query);
    if (!qNorm) throw Error("Blocked: native label required");
    const matches = controls.filter((c) => {
      const n = normalizeText(c.name);
      return (!role || c.role === role) && (n === qNorm || n.includes(qNorm));
    });
    const match = matches.length === 1 ? matches[0] : null;
    if (!match || !this.runDesktopStep) {
      throw Error(`Could not locate native control "${query || ref}".`);
    }
    const res = await this.runDesktopStep(
      { action: "click", x: match.x, y: match.y },
      {
        nativeItem: match,
        nativeFocus: context?.nativeFocus,
        expectedApp: context?.activeApp,
        signal,
        requireReview: false,
        approvedByPlan: context?.planApproved,
      },
    );
    const after = await this.observe(context, { signal });
    return {
      backend: "native_ax",
      clicked: match.name,
      changed: true,
      outcome: res || `Clicked native control "${match.name}"`,
      observation: after,
    };
  }

  async selectOption(context, { ref, option }, signal) {
    if (!this.#useBrowser(context) || !context.lastBrowserSnapshot)
      throw Error("Blocked: dropdown requires an observed browser target");
    const res = await this.browserCdp.selectOption({
      ref,
      option,
      snapshotId: context.lastBrowserSnapshot.snapshotId,
      signal,
    });
    if (!res.valueVerified)
      throw Error("Blocked: unverified dropdown selection");
    context.lastBrowserSnapshot = res.snapshot;
    context.lastObservation = browserObservation(res.snapshot);
    return {
      backend: "browser_cdp",
      valueVerified: true,
      outcome: "Verified selection: " + res.option,
      observation: context.lastObservation,
    };
  }

  async enterText(
    context,
    {
      ref = "",
      query = "",
      role = "",
      text,
      submit = false,
      clearFirst = true,
    },
    signal,
  ) {
    if (this.#useBrowser(context)) {
      const res = await this.browserCdp.enterText({
        snapshotId: context.lastBrowserSnapshot?.snapshotId,
        ref,
        query,
        role,
        text,
        submit,
        clearFirst,
        signal,
      });
      if (!res.valueVerified) throw Error("Blocked: input readback failed");
      const obs = browserObservation(res.snapshot);
      context.lastObservation = obs;
      context.lastBrowserSnapshot = res.snapshot;
      return {
        backend: "browser_cdp",
        valueVerified: res.valueVerified,
        submitAttempted: submit,
        outcome: `Verified text in "${res.target}"${submit ? ". Enter sent, result not yet verified" : ""}`,
        observation: obs,
      };
    }

    if (!this.runDesktopStep) {
      throw Error("Desktop input driver is unavailable.");
    }
    if (submit)
      throw Error(
        "Blocked: native form submission requires separate verified input.",
      );
    const res = await this.runDesktopStep(
      { action: "type", text },
      {
        signal,
        requireReview: false,
        approvedByPlan: context?.planApproved,
        nativeFocus: context?.nativeFocus,
        expectedApp: context?.activeApp,
      },
    );
    const after = await this.observe(context, { signal });
    return {
      backend: "native_ax",
      valueVerified: false,
      outcome: res || `Typed ${text.length} character(s)`,
      observation: after,
    };
  }

  async pressKey(context, { key }, signal) {
    if (this.#useBrowser(context)) {
      const res = await this.browserCdp.pressKey(key, { signal });
      const obs = {
        backend: "browser_cdp",
        frontmostApp: "Brave Browser",
        url: res.snapshot.url,
        title: res.snapshot.title,
        visibleText: res.snapshot.visibleText,
        ocrText: res.snapshot.visibleText,
        axControlCount: res.snapshot.elements.length,
        elements: res.snapshot.elements,
        captchaDetected: res.snapshot.captchaDetected,
        verified: false,
      };
      context.lastObservation = obs;
      context.lastBrowserSnapshot = res.snapshot;
      return { outcome: `Pressed ${res.key} in browser`, observation: obs };
    }
    const res = await this.runDesktopStep(
      { action: "press", key, text: key },
      { signal, requireReview: false, approvedByPlan: context?.planApproved },
    );
    return { outcome: res || `Pressed ${key}` };
  }

  async scroll(context, { dy = 450 }, signal) {
    if (this.#useBrowser(context)) {
      const res = await this.browserCdp.scroll(dy, { signal });
      const obs = {
        backend: "browser_cdp",
        frontmostApp: "Brave Browser",
        url: res.snapshot.url,
        title: res.snapshot.title,
        visibleText: res.snapshot.visibleText,
        ocrText: res.snapshot.visibleText,
        axControlCount: res.snapshot.elements.length,
        elements: res.snapshot.elements,
        captchaDetected: res.snapshot.captchaDetected,
        verified: false,
      };
      context.lastObservation = obs;
      context.lastBrowserSnapshot = res.snapshot;
      return { outcome: `Scrolled page (${dy})`, observation: obs };
    }
    const res = await this.runDesktopStep(
      { action: "scroll", dy },
      { signal, requireReview: false, approvedByPlan: context?.planApproved },
    );
    return { outcome: res || `Scrolled ${dy}` };
  }

  async waitForState(
    context,
    { text = "", urlContains = "", role = "", timeoutMs = 6000 },
    signal,
  ) {
    if (this.#useBrowser(context)) {
      const res = await this.browserCdp.waitForState({
        text,
        urlContains,
        role,
        timeoutMs,
        signal,
      });
      const obs = {
        backend: "browser_cdp",
        frontmostApp: "Brave Browser",
        url: res.snapshot.url,
        title: res.snapshot.title,
        visibleText: res.snapshot.visibleText,
        ocrText: res.snapshot.visibleText,
        axControlCount: res.snapshot.elements.length,
        elements: res.snapshot.elements,
        captchaDetected: res.snapshot.captchaDetected,
        verified: res.matched,
      };
      context.lastObservation = obs;
      context.lastBrowserSnapshot = res.snapshot;
      return {
        matched: res.matched,
        outcome: res.matched
          ? `Observed expected state (${text || urlContains || role})`
          : `Timed out waiting for ${text || urlContains || role}`,
        observation: obs,
      };
    }
    await new Promise((r) => setTimeout(r, Math.min(timeoutMs, 1500)));
    const obs = await this.observe(context, {
      needOcr: Boolean(text),
      query: text,
      signal,
    });
    const matched =
      !text || (obs.ocrText || "").toLowerCase().includes(text.toLowerCase());
    return {
      matched,
      outcome: matched ? `Observed "${text}"` : `Did not observe "${text}"`,
      observation: obs,
    };
  }

  async verifyState(
    context,
    {
      milestoneId = "",
      expectText = "",
      expectUrlContains = "",
      expectTitleContains = "",
      expectElement = "",
    },
    signal,
  ) {
    const obs = await this.observe(context, {
      needVision: false,
      needOcr: !this.#useBrowser(context),
      query: expectText || expectElement || expectTitleContains,
      signal,
    });
    const hayText = normalizeText(
      `${obs.title || ""} ${obs.visibleText || ""} ${obs.ocrText || ""}`,
    );
    const okText = !expectText || hayText.includes(normalizeText(expectText));
    const okTitle =
      !expectTitleContains ||
      normalizeText(obs.title || "").includes(
        normalizeText(expectTitleContains),
      );
    const current = URL.canParse(obs.url) ? new URL(obs.url) : null;
    const requested = URL.canParse(context.requestedUrl)
      ? new URL(context.requestedUrl)
      : null;
    const okUrl =
      (!requested || current?.origin === requested.origin) &&
      matchesBrowserUrl(obs.url, expectUrlContains);
    const okEl =
      !expectElement ||
      (obs.elements || []).some(
        (e) =>
          e.visible !== false &&
          normalizeText(e.name) === normalizeText(expectElement),
      );
    const verified = Boolean(
      (normalizeText(expectText) ||
        normalizeText(expectElement) ||
        normalizeText(expectTitleContains)) &&
      okText &&
      okTitle &&
      okUrl &&
      okEl &&
      !obs.captchaDetected,
    );
    return {
      verified,
      milestoneId,
      evidence: [
        obs.url ? `URL: ${obs.url}` : "",
        obs.title ? `Title: ${obs.title}` : "",
        expectText
          ? `Text "${expectText}": ${okText ? "found" : "missing"}`
          : "",
      ]
        .filter(Boolean)
        .join(" · "),
      observation: obs,
    };
  }
}

module.exports = { CapabilityRouter, findUniqueOcrBox, normalizeText };
