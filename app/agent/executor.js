const { listDownloads } = require("./skills");
const { sameFocus } = require("../controls/native-scope");
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");
const {
  findInstalledMacApp,
  isSensitiveSecretPath,
  resolveSafePath,
  validateUrl,
} = require("./action-schema");
const { CapabilityRouter } = require("./capabilities");
const { matchLabel } = require("../pointing");

const execFileAsync = promisify(execFile);

class AgentExecutor {
  constructor({
    runDesktopStep,
    getControlMap,
    observer,
    browserCdp = null,
    capabilities = null,
    openPath = null,
    platform = process.platform,
    launchNativeApp = null,
    launchDefaultUrl = null,
    readNativeFocus = null,
    requestApproval = null,
    getExtraAllowedRoots = () => [],
    execFileFn = execFileAsync,
    fsImpl = fs,
  }) {
    this.runDesktopStep = runDesktopStep;
    this.getControlMap = getControlMap;
    this.observer = observer;
    this.browserCdp = browserCdp;
    this.capabilities =
      capabilities ||
      new CapabilityRouter({
        browserCdp,
        observer,
        getControlMap,
        runDesktopStep,
      });
    this.openPath = openPath;
    this.platform = platform;
    this.launchNativeApp = launchNativeApp;
    this.launchDefaultUrl = launchDefaultUrl;
    this.readNativeFocus = readNativeFocus;
    this.requestApproval = requestApproval;
    this.getExtraAllowedRoots = getExtraAllowedRoots;
    this.execFileFn = execFileFn;
    this.fs = fsImpl;
  }

  async observe(context, options = {}) {
    return this.capabilities.observe(context, options);
  }

  executeControlledStep(step, context, signal, beforeDispatch) {
    return this.executeStep(step, context, signal, beforeDispatch);
  }

  async executeStep(step, context, signal, beforeDispatch) {
    signal?.throwIfAborted?.();
    const { action, args } = step;
    if (
      context.backend === "browser" &&
      (["click", "click_optional", "type_text"].includes(action) ||
        (["press_key", "scroll", "click_element", "enter_text"].includes(
          action,
        ) &&
          !this.capabilities.hasBrowserBackend()))
    )
      throw Error("Blocked: no desktop fallback for browser input");

    const boundInput =
      [
        "type_text",
        "press_key",
        "scroll",
        "enter_text",
        "click",
        "click_optional",
        "click_element",
      ].includes(action) &&
      context.backend !== "browser" &&
      this.readNativeFocus;
    const nativeFocus = boundInput ? await this.readNativeFocus(signal) : null;
    if (
      boundInput &&
      (!nativeFocus ||
        (["type_text", "press_key", "enter_text"].includes(action) &&
          !nativeFocus.control) ||
        (["type_text", "enter_text"].includes(action) && !nativeFocus.editable))
    )
      throw Error("Blocked: no eligible focused native input target.");
    if (
      context.verifiedNativeFocus &&
      !sameFocus(
        context.verifiedNativeFocus,
        nativeFocus,
        ["type_text", "press_key", "enter_text"].includes(action),
      )
    )
      throw Error("Blocked: native focus changed since AI verification.");
    context.nativeFocus = nativeFocus;
    signal?.throwIfAborted();
    if (step.risk === "sensitive" && action !== "request_approval") {
      if (!this.requestApproval) {
        throw Error("Sensitive actions require an approval handler.");
      }
      const snapshot = context.lastBrowserSnapshot;
      if (
        context.backend === "browser" &&
        ["click_element", "select_option", "enter_text"].includes(action) &&
        (!snapshot ||
          !args.ref ||
          !snapshot.elements.some((el) => el.ref === args.ref))
      )
        throw Error("Blocked: sensitive action requires a bound target");
      const approved = await this.requestApproval({
        reason: `Approve sensitive action: ${step.description}`,
        details: `${action} (${JSON.stringify(args)}) ${snapshot?.elements?.find((el) => el.ref === args.ref)?.name || ""} ${snapshot?.url || context.activeApp || ""}`,
      });
      if (!approved) throw Error("Action cancelled by user.");
      if (snapshot && this.browserCdp?.lastSnapshot !== snapshot)
        throw Error("Blocked: approval target changed");
    }

    signal?.throwIfAborted?.();
    await beforeDispatch?.();
    signal?.throwIfAborted?.();
    switch (action) {
      case "open_application":
      case "focus_application": {
        if (this.platform === "win32") {
          if (!this.launchNativeApp)
            throw Error("Blocked: native application launch unavailable.");
          await this.launchNativeApp(args.app, signal);
          context.activeApp = args.app;
          return {
            outcome: `Requested launch of ${args.app}`,
            activeApp: args.app,
          };
        }
        const info = findInstalledMacApp(args.app, this.fs.existsSync);
        if (!info.installed) {
          throw Error(`${info.name} is not installed on this Mac.`);
        }
        await this.execFileFn("/usr/bin/open", ["-a", info.name], {
          signal,
          timeout: 8000,
        });
        context.activeApp = info.name;
        return { outcome: `Opened ${info.name}`, activeApp: info.name };
      }

      case "navigate": {
        if (this.capabilities?.hasBrowserBackend()) {
          return this.capabilities.navigate(context, args, signal);
        }
        // Fallback when no CDP backend was injected
        const cleanUrl = validateUrl(args.url);
        if (this.platform === "win32") {
          if (!this.launchDefaultUrl || args.browser)
            throw Error("Blocked: requested browser launch unavailable.");
          await this.launchDefaultUrl(cleanUrl, signal);
          return { outcome: "Requested opening the URL" };
        }
        await this.execFileFn(
          "/usr/bin/open",
          ["-a", args.browser || "Brave Browser", cleanUrl],
          {
            signal,
            timeout: 8000,
          },
        );
        context.activeApp = args.browser || "Brave Browser";
        return {
          outcome: `Opened ${cleanUrl} in ${context.activeApp}`,
          activeApp: context.activeApp,
        };
      }

      case "open_url": {
        const cleanUrl = validateUrl(args.url);
        if (
          this.capabilities?.hasBrowserBackend() &&
          (!args.browser || /brave/i.test(args.browser)) &&
          !context.preferOsOpen
        ) {
          return this.capabilities.navigate(context, { url: cleanUrl }, signal);
        }
        if (this.platform === "win32") {
          if (!this.launchDefaultUrl || args.browser)
            throw Error("Blocked: requested browser launch unavailable.");
          await this.launchDefaultUrl(cleanUrl, signal);
          return { outcome: "Requested opening the URL" };
        }
        let openArgs = [cleanUrl];
        let targetApp = "Default Browser";
        if (args.browser) {
          const bInfo = findInstalledMacApp(args.browser, this.fs.existsSync);
          if (!bInfo.installed) {
            throw Error(`${bInfo.name} is not installed on this Mac.`);
          }
          openArgs = ["-a", bInfo.name, cleanUrl];
          targetApp = bInfo.name;
        }
        await this.execFileFn("/usr/bin/open", openArgs, {
          signal,
          timeout: 8000,
        });
        if (args.browser) {
          signal?.throwIfAborted?.();
          await this.execFileFn("/usr/bin/open", ["-a", targetApp], {
            signal,
            timeout: 5000,
          }).catch(() => {});
        }
        context.activeApp = targetApp;
        return {
          outcome: `Navigated to ${cleanUrl} in ${targetApp}`,
          activeApp: targetApp,
        };
      }

      case "find_element": {
        return this.capabilities.findElement(context, args, signal);
      }

      case "read_visible_text": {
        return this.capabilities.readVisibleText(context, args, signal);
      }

      case "click_element": {
        return this.capabilities.clickElement(context, args, signal);
      }

      case "select_option":
        return this.capabilities.selectOption(context, args, signal);
      case "enter_text": {
        return this.capabilities.enterText(context, args, signal);
      }

      case "wait_for_state": {
        return this.capabilities.waitForState(context, args, signal);
      }

      case "verify_state": {
        const res = await this.capabilities.verifyState(context, args, signal);
        if (args.milestoneId) {
          context.milestones = context.milestones || {};
          context.milestones[args.milestoneId] = {
            id: args.milestoneId,
            verified: res.verified,
            required: true,
            evidence: res.evidence,
          };
        }
        return {
          outcome: res.verified
            ? `Verified ${args.milestoneId || "state"}: ${res.evidence}`
            : `State check did not match: ${res.evidence}`,
          observation: res.observation,
          milestone: args.milestoneId
            ? context.milestones[args.milestoneId]
            : undefined,
        };
      }

      case "wait": {
        const stepMs = 50;
        let remaining = Number(args.ms) || 500;
        while (remaining > 0) {
          signal?.throwIfAborted?.();
          await context.checkIdle?.();
          const slice = Math.min(remaining, stepMs);
          await new Promise((r) => setTimeout(r, slice));
          remaining -= slice;
        }
        return { outcome: `Waited ${args.ms} ms` };
      }

      case "read_accessibility": {
        const obs = await this.observer.observe({
          needVision: false,
          needOcr: false,
          query: args.query || "",
          signal,
        });
        context.lastObservation = obs;
        if (obs.frontmostApp) context.activeApp = obs.frontmostApp;
        return {
          outcome: `AX controls: ${obs.axControlCount}${obs.frontmostApp ? ` (${obs.frontmostApp})` : ""}`,
          observation: obs,
        };
      }

      case "capture_screen":
      case "inspect_window": {
        const obs = await this.observer.observe({
          needVision: true,
          needOcr: true,
          query: args.query || "",
          reason: args.reason || step.description,
          signal,
        });
        context.lastObservation = obs;
        if (obs.frontmostApp) context.activeApp = obs.frontmostApp;
        if (obs.captchaDetected) {
          throw Error(
            "Paused: Automated verification/CAPTCHA detected on screen. Complete it manually in the browser, then retry.",
          );
        }
        return {
          outcome:
            obs.visionSummary ||
            obs.ocrText?.slice(0, 140) ||
            (obs.screenCaptured
              ? "Screen captured (no text parsed)"
              : "Capture skipped"),
          observation: obs,
        };
      }

      case "find_text": {
        const obs = await this.observer.observe({
          needVision: true,
          needOcr: true,
          query: args.query,
          reason: `Locate "${args.query}" on screen`,
          signal,
        });
        context.lastObservation = obs;
        const hitAx = obs.axControls.find((c) =>
          c.name.toLowerCase().includes(args.query.toLowerCase()),
        );
        const foundInOcr = obs.ocrText
          .toLowerCase()
          .includes(args.query.toLowerCase());
        return {
          outcome: hitAx
            ? `Found AX control "${hitAx.name}"`
            : foundInOcr
              ? `Visible text "${args.query}" detected on screen`
              : obs.visionSummary || `Looked for "${args.query}" on screen`,
          observation: obs,
        };
      }

      case "verify_milestone": {
        const obs = await this.observer.observe({
          needVision: true,
          needOcr: true,
          query: args.expected || args.expectedAll?.join(" ") || "",
          reason: step.description,
          signal,
        });
        context.lastObservation = obs;
        if (obs.frontmostApp) context.activeApp = obs.frontmostApp;
        const visible = [
          obs.ocrText || "",
          ...(obs.axControls || []).map((control) => control.name || ""),
        ]
          .join("\n")
          .toLowerCase();
        const normalizeEvidence = (text) =>
          String(text || "")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, " ")
            .trim()
            .replace(/\s+/g, " ");
        const normalizedVisible = normalizeEvidence(visible);
        const includesVisible = (text) =>
          normalizedVisible.includes(normalizeEvidence(text));
        const expectedAll = (args.expectedAll || []).every((text) =>
          includesVisible(text),
        );
        const expectedAny =
          !(args.expectedAny || []).length ||
          (args.expectedAny || []).some((text) => includesVisible(text));
        const expected = !args.expected || includesVisible(args.expected);
        const forbidden = (args.forbiddenAny || []).some((text) =>
          includesVisible(text),
        );
        const expectedApp =
          !args.expectedApp ||
          normalizeEvidence(obs.frontmostApp) ===
            normalizeEvidence(args.expectedApp);
        const visualExpected =
          !(args.visualExpectedAny || []).length ||
          (obs.screenCaptured &&
            (args.visualExpectedAny.some((text) =>
              normalizeEvidence(obs.visionSummary).includes(
                normalizeEvidence(text),
              ),
            ) ||
              args.visualExpectedAny.some((text) => {
                if (normalizeEvidence(text) === "bookmyshow") {
                  return (
                    /\b(?:book|baok)[a-z0-9]*show\b/.test(normalizedVisible) ||
                    /\bmyshow\b/.test(normalizedVisible)
                  );
                }
                return includesVisible(text);
              })));
        const hasTextEvidence = Boolean(obs.ocrText || obs.axControlCount);
        const hasVisualEvidence =
          Boolean((args.visualExpectedAny || []).length) &&
          obs.screenCaptured &&
          visualExpected;
        const verified =
          [
            args.expected,
            args.expectedApp,
            ...(args.expectedAll || []),
            ...(args.expectedAny || []),
            ...(args.visualExpectedAny || []),
          ].some((t) => normalizeEvidence(t)) &&
          expected &&
          expectedAll &&
          expectedAny &&
          !forbidden &&
          expectedApp &&
          visualExpected &&
          !obs.captchaDetected &&
          (hasTextEvidence || hasVisualEvidence);
        context.milestones = context.milestones || {};
        context.milestones[args.id] = {
          id: args.id,
          verified,
          required: args.required !== false,
          outcomeWhenMissing: args.outcomeWhenMissing,
          evidence: obs.ocrText || obs.visionSummary || "",
        };
        if (obs.captchaDetected) {
          throw Error(
            "Paused: Automated verification/CAPTCHA detected. Complete it manually, then retry.",
          );
        }
        return {
          outcome: verified
            ? `Verified milestone "${args.id}" from visible evidence`
            : `Could not verify milestone "${args.id}"`,
          observation: obs,
          milestone: context.milestones[args.id],
        };
      }

      case "click":
      case "click_optional": {
        let clickX = args.x;
        let clickY = args.y;
        let requireReview =
          step.risk === "sensitive" || (args.x != null && args.y != null);
        let nativeItem;
        let matchedName = "";
        let visualObservation = null;
        if (args.target) {
          const items = (await this.getControlMap()) || [];
          const query = args.target.toLowerCase();
          let candidates = items.filter((c) => {
            const name = c.name.toLowerCase();
            if (name === query) return true;
            if (args.exactTarget) return false;
            if (query === "clear" && name === "all clear") return true;
            if (query === "all clear" && name === "clear") return true;
            return false;
          });
          if (!args.exactTarget && !candidates.length && query.length >= 3)
            candidates = items.filter((c) =>
              c.name.toLowerCase().includes(query),
            );
          if (candidates.length > 1)
            throw Error("Blocked: ambiguous native control");
          const match = candidates[0];
          if (!match && args.exactTarget) {
            if (action !== "click_optional")
              throw Error("Blocked: exact native target missing.");
            return {
              optionalTargetMissing: true,
              outcome: "Optional exact target missing",
            };
          }
          if (
            (args.contextExpectedAll || []).length ||
            (args.contextExpectedAny || []).length
          ) {
            visualObservation = await this.observer?.observe({
              needVision: true,
              needOcr: true,
              reason: `Verify the visible context before clicking "${args.target}"`,
              signal,
            });
            const evidence = [
              visualObservation?.ocrText || "",
              visualObservation?.visionSummary || "",
              ...(visualObservation?.axControls || []).map(
                (control) => control.name || "",
              ),
            ]
              .join("\n")
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, " ")
              .replace(/\s+/g, " ")
              .trim();
            const contextMatches =
              visualObservation?.screenCaptured &&
              (!args.expectedApp ||
                visualObservation.frontmostApp
                  ?.toLowerCase()
                  .includes(args.expectedApp.toLowerCase())) &&
              (args.contextExpectedAll || []).every((text) =>
                evidence.includes(
                  text
                    .toLowerCase()
                    .replace(/[^a-z0-9]+/g, " ")
                    .replace(/\s+/g, " ")
                    .trim(),
                ),
              ) &&
              (!(args.contextExpectedAny || []).length ||
                args.contextExpectedAny.some((text) =>
                  evidence.includes(
                    text
                      .toLowerCase()
                      .replace(/[^a-z0-9]+/g, " ")
                      .replace(/\s+/g, " ")
                      .trim(),
                  ),
                ));
            if (!contextMatches) {
              if (action === "click_optional") {
                return {
                  outcome: `Optional target "${args.target}" was not in the verified context; no click performed`,
                  optionalTargetMissing: true,
                  observation: visualObservation,
                };
              }
              throw Error(
                `Blocked: Refused to click "${args.target}" because its required visible context could not be verified.`,
              );
            }
          }
          if (match) {
            nativeItem = match;
            matchedName = match.name.toLowerCase();
            clickX = match.x;
            clickY = match.y;
          } else {
            const obs =
              visualObservation ||
              (await this.observer?.observe({
                needOcr: true,
                reason: `Locate the visible "${args.target}" control before clicking`,
                signal,
              }));
            context.lastObservation = obs;
            if (obs?.frontmostApp) context.activeApp = obs.frontmostApp;
            const appMatches =
              !args.expectedApp ||
              obs?.frontmostApp
                ?.toLowerCase()
                .includes(args.expectedApp.toLowerCase());
            const size = obs?.ocrFrameSize;
            const point =
              obs?.screenCaptured &&
              !obs.ocrCropped &&
              appMatches &&
              size?.width > 0 &&
              size?.height > 0
                ? matchLabel(
                    obs.ocrWords || [],
                    args.target,
                    size.width,
                    size.height,
                  )
                : null;
            if (!point) {
              if (action === "click_optional") {
                return {
                  outcome: `Optional target "${args.target}" was not uniquely visible; no click performed`,
                  optionalTargetMissing: true,
                  observation: obs,
                };
              }
              throw Error(
                !appMatches
                  ? `Blocked: Refused visual click: expected ${args.expectedApp}, but the foreground app is ${obs?.frontmostApp || "unknown"}.`
                  : `Blocked: Could not uniquely identify "${args.target}" in a fresh screenshot; no click performed.`,
              );
            }
            clickX = point.x;
            clickY = point.y;
            requireReview = true;
          }
        }
        const desktopAction =
          args.button === "right"
            ? "right_click"
            : args.count === 2
              ? "double_click"
              : "click";
        signal?.throwIfAborted?.();
        const res = await this.runDesktopStep(
          { action: desktopAction, x: clickX, y: clickY },
          {
            nativeItem,
            nativeFocus,
            expectedApp: args.expectedApp || context.activeApp,
            requireReview,
            signal,
            approvedByPlan: context.planApproved,
          },
        );
        if (args.target && matchedName === "") {
          const after = await this.observer?.observe({
            needOcr: true,
            reason: `Verify the screen after clicking "${args.target}"`,
            signal,
          });
          context.lastObservation = after;
          if (after?.frontmostApp) context.activeApp = after.frontmostApp;
          if (
            !after?.screenCaptured ||
            (args.expectedApp &&
              !after.frontmostApp
                ?.toLowerCase()
                .includes(args.expectedApp.toLowerCase()))
          ) {
            throw Error(
              `The click on "${args.target}" was issued, but the resulting screen could not be verified.`,
            );
          }
        }
        return {
          outcome: res || `Clicked ${args.target || `(${clickX}, ${clickY})`}`,
          observation:
            args.target && matchedName === "" ? context.lastObservation : null,
        };
      }

      case "type_text": {
        signal?.throwIfAborted?.();
        const res = await this.runDesktopStep(
          { action: "type", text: args.text },
          {
            nativeFocus,
            expectedApp: context.activeApp,
            requireReview: step.risk === "sensitive",
            signal,
            approvedByPlan: context.planApproved,
          },
        );
        const observation = this.readNativeFocus
          ? await this.observe(context, { signal })
          : undefined;
        return {
          outcome:
            res || `Typing attempted for ${args.text.length} character(s)`,
          observation,
        };
      }

      case "press_key": {
        if (
          context?.backend === "browser" &&
          this.capabilities?.hasBrowserBackend()
        ) {
          return this.capabilities.pressKey(context, args, signal);
        }
        signal?.throwIfAborted?.();
        const res = await this.runDesktopStep(
          { action: "press", key: args.key, text: args.key },
          {
            nativeFocus,
            expectedApp: context.activeApp,
            requireReview: step.risk === "sensitive",
            signal,
            approvedByPlan: context.planApproved,
          },
        );
        const observation = this.readNativeFocus
          ? await this.observe(context, { signal })
          : undefined;
        return {
          outcome: res || `Key combination attempted: ${args.key}`,
          observation,
        };
      }

      case "scroll": {
        if (
          context?.backend === "browser" &&
          this.capabilities?.hasBrowserBackend()
        ) {
          return this.capabilities.scroll(context, args, signal);
        }
        signal?.throwIfAborted?.();
        const res = await this.runDesktopStep(
          { action: "scroll", dy: args.dy },
          {
            nativeFocus,
            expectedApp: context.activeApp,
            requireReview: false,
            signal,
            approvedByPlan: context.planApproved,
          },
        );
        return { outcome: res || `Scrolled ${args.dy}` };
      }

      case "list_directory": {
        if (context.skill?.id === "list") {
          const listing = await listDownloads(this.fs.promises, signal);
          return {
            listing,
            outcome:
              listing.entries.map(({ name }) => name).join(", ") +
                (listing.truncated ? " (bounded listing)" : "") ||
              "No files in Downloads.",
          };
        }
        const dirPath = resolveSafePath(args.path, this.getExtraAllowedRoots());
        const entries = this.fs.readdirSync(dirPath, { withFileTypes: true });
        const files = [];
        for (const entry of entries) {
          if (!entry.isFile()) continue;
          const full = path.join(dirPath, entry.name);
          if (isSensitiveSecretPath(full)) continue;
          if (
            args.filterExt &&
            path.extname(entry.name).toLowerCase() !== args.filterExt
          ) {
            continue;
          }
          const st = this.fs.statSync(full);
          files.push({
            name: entry.name,
            path: full,
            sizeBytes: st.size,
            modifiedAt: st.mtimeMs,
          });
        }
        if (args.sortBy === "mtime") {
          files.sort((a, b) => b.modifiedAt - a.modifiedAt);
        } else {
          files.sort((a, b) => a.name.localeCompare(b.name));
        }
        context.lastListedFiles = files;
        context.lastListedDir = dirPath;
        const summary = files.length
          ? `Found ${files.length} matching file(s) in ${dirPath}. Latest: ${files[0].name}`
          : `No matching files found in ${dirPath}.`;
        return { outcome: summary, files: files.slice(0, 20) };
      }

      case "read_file": {
        const resolved = resolveSafePath(
          args.path,
          this.getExtraAllowedRoots(),
        );
        const st = this.fs.statSync(resolved);
        const raw = this.fs.readFileSync(resolved, "utf8").slice(0, 24000);
        return {
          outcome: `Read ${path.basename(resolved)} (${st.size} bytes)`,
          content: raw,
        };
      }

      case "open_file": {
        let targetPath = args.path;
        if (
          (targetPath === "$LATEST_MATCH" ||
            (context.lastListedFiles?.length &&
              resolveSafePath(targetPath, this.getExtraAllowedRoots()) ===
                context.lastListedDir)) &&
          context.lastListedFiles?.length
        ) {
          targetPath = context.lastListedFiles[0].path;
        }
        const resolved = resolveSafePath(
          targetPath,
          this.getExtraAllowedRoots(),
        );
        if (!this.fs.existsSync(resolved)) {
          throw Error(`File not found: ${path.basename(resolved)}`);
        }
        if (args.app) {
          if (this.platform === "win32")
            throw Error(
              "Blocked: opening a file in a named Windows application is unavailable.",
            );
          const appInfo = findInstalledMacApp(args.app, this.fs.existsSync);
          if (!appInfo.installed)
            throw Error(`${appInfo.name} is not installed.`);
          await this.execFileFn(
            "/usr/bin/open",
            ["-a", appInfo.name, resolved],
            {
              signal,
              timeout: 8000,
            },
          );
          return {
            outcome: `Opened ${path.basename(resolved)} in ${appInfo.name}`,
          };
        }
        if (this.openPath) {
          const errMsg = await this.openPath(resolved);
          if (errMsg) throw Error(errMsg);
        } else {
          await this.execFileFn("/usr/bin/open", [resolved], {
            signal,
            timeout: 8000,
          });
        }
        return { outcome: `Opened ${path.basename(resolved)}` };
      }

      case "request_approval": {
        if (!this.requestApproval) {
          throw Error(
            "Approval handler is required for user confirmation steps.",
          );
        }
        const ok = await this.requestApproval({
          reason: args.reason,
          details: args.summary,
        });
        signal?.throwIfAborted?.();
        if (!ok) throw Error("Paused or cancelled by user.");
        return { outcome: "User confirmed step", approvalState: "approved" };
      }

      case "complete_task": {
        const obs = context.lastObservation;
        let finalSummary = args.summary;
        if (obs?.visionSummary) {
          finalSummary = `${args.summary}\n\nObserved on screen: ${obs.visionSummary}`;
        } else if (obs?.visibleText) {
          finalSummary = `${args.summary}\n\nObserved page: ${obs.title || obs.url || ""}\n${obs.visibleText.slice(0, 600)}`;
        } else if (context.lastListedFiles?.length) {
          const top = context.lastListedFiles[0];
          finalSummary = `${args.summary} (${top.name}, ${Math.round(top.sizeBytes / 1024)} KB)`;
        }
        return { outcome: finalSummary, completedSummary: finalSummary };
      }

      default:
        throw Error(`Unsupported agent action: ${action}`);
    }
  }
}

module.exports = { AgentExecutor };
