(function () {
  const $ = (id) => document.getElementById(id);
  const views = [
    "home",
    "conversation",
    "computer",
    "study",
    "developer",
    "tasks",
    "settings",
  ];
  const viewTitles = {
    home: "Home",
    conversation: "AI Conversation",
    computer: "Computer Mode",
    study: "Study Mode",
    developer: "Developer Mode",
    tasks: "Tasks & Activity",
    settings: "Settings",
  };

  let activeView = "home";
  let currentPrefs = null;
  let conversations = [];
  let activeConversationId = null;
  let pendingUserPrompt = null;
  let lastBusy = false;
  let currentVoice = false;
  let actionLog = [];
  let studyNotes = [
    {
      tag: "UI Placeholder",
      text: "Document notes saved in this session appear here.",
    },
  ];
  let studyDocLoaded = false;
  let devFileLoaded = false;
  let activeStream = {
    active: false,
    target: "conversation",
    conversationId: null,
    secondaryBubble: null,
  };
  let latestMemory = { rssBytes: 0, processCount: 0, isEstimate: true };
  let latestAiStatus = null;
  let reviewToken = null;
  let latestAgentState = { current: null, history: [] };

  if (navigator.platform?.toLowerCase().includes("mac")) {
    document.body.classList.add("platform-darwin");
  }

  function updateGreeting() {
    const hour = new Date().getHours();
    const part = hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening";
    $("homeGreetingTitle").innerHTML = `Good <em>${part}.</em>`;
  }
  updateGreeting();

  function formatTime() {
    return new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function formatBytesLabel(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    if (bytes < 1024 * 1024 * 1024)
      return (bytes / (1024 * 1024)).toFixed(0) + " MB";
    return (bytes / (1024 * 1024 * 1024)).toFixed(2) + " GB";
  }

  function formatDbTime(ts) {
    if (!ts) return formatTime();
    return new Date(ts).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  async function loadPersistedConversations(selectId = null) {
    const list = await sky.invoke("aiListConversations").catch(() => null);
    if (!Array.isArray(list)) return;
    conversations = list.map((c) => {
      const existing = conversations.find((x) => x.id === c.id);
      return {
        ...c,
        messages: existing?.messages || [],
        loaded: existing?.loaded || false,
      };
    });
    if (selectId) activeConversationId = selectId;
    else if (
      !activeConversationId &&
      conversations.length > 0 &&
      !conversations[0].loaded
    ) {
      activeConversationId = conversations[0].id;
    }
    renderRecentHistory();
    if (activeConversationId) {
      await openPersistedConversation(activeConversationId);
    } else {
      renderConversation();
    }
  }

  async function openPersistedConversation(id) {
    if (!id) return;
    const full = await sky.invoke("aiGetConversation", id).catch(() => null);
    if (!full) return;
    const convObj = {
      ...full,
      loaded: true,
      messages: (full.messages || []).map((m) => ({
        id: m.id,
        role: m.role === "user" ? "user" : "vex",
        text: m.content,
        status: m.status,
        model: m.modelName,
        time: formatDbTime(m.createdAt),
      })),
    };
    const idx = conversations.findIndex((c) => c.id === id);
    if (idx >= 0) conversations[idx] = convObj;
    else conversations.unshift(convObj);
    activeConversationId = id;
    renderRecentHistory();
    renderConversation();
  }

  async function createConversation(title) {
    const created = await sky
      .invoke("aiCreateConversation", {
        title: title || "New conversation",
        mode: activeView === "home" ? "home" : "conversation",
      })
      .catch(() => null);
    const conv = created
      ? { ...created, messages: [], loaded: true }
      : {
          id: String(Date.now()) + "-" + Math.random().toString(36).slice(2, 6),
          title: title || "New conversation",
          messages: [],
          steps: [],
          status: "idle",
          loaded: true,
        };
    conversations.unshift(conv);
    activeConversationId = conv.id;
    renderRecentHistory();
    renderConversation();
    return conv;
  }

  function getActiveConversation() {
    return conversations.find((c) => c.id === activeConversationId) || null;
  }

  function renderRecentHistory() {
    const list = $("recentHistoryList");
    $("sidebarTaskBadge").textContent = String(conversations.length);
    if (!conversations.length) {
      list.innerHTML = '<span class="recent-empty">No conversations yet</span>';
      return;
    }
    list.replaceChildren();
    for (const conv of conversations.slice(0, 8)) {
      const row = document.createElement("div");
      row.className = "recent-item-row";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className =
        "recent-item" + (conv.id === activeConversationId ? " active" : "");
      btn.textContent = conv.title;
      btn.title = conv.title;
      btn.onclick = async () => {
        activeConversationId = conv.id;
        await openPersistedConversation(conv.id);
        switchView("conversation");
      };
      const del = document.createElement("button");
      del.type = "button";
      del.className = "recent-delete-btn";
      del.title = "Delete conversation";
      del.setAttribute("aria-label", "Delete conversation");
      del.textContent = "×";
      del.onclick = async (e) => {
        e.stopPropagation();
        await sky.invoke("aiDeleteConversation", conv.id).catch(() => {});
        conversations = conversations.filter((c) => c.id !== conv.id);
        if (activeConversationId === conv.id) {
          activeConversationId = conversations[0]?.id || null;
        }
        renderRecentHistory();
        if (activeConversationId) {
          await openPersistedConversation(activeConversationId);
        } else {
          renderConversation();
        }
      };
      row.append(btn, del);
      list.appendChild(row);
    }
  }

  function renderConversation() {
    const feed = $("conversationFeed");
    const conv = getActiveConversation();
    if (!conv || !conv.messages.length) {
      feed.innerHTML = `
        <div class="msg-vex-row">
          <div class="orb-avatar">
            <img src="../assets/vex_orb_core.jpg" alt="VEX" />
          </div>
          <div class="msg-vex-body">
            <div class="msg-vex-meta">
              <span class="msg-vex-author">VEX</span>
              <span class="msg-vex-time">Ready</span>
            </div>
            <p class="msg-vex-text">Start a request below. Built-in desktop commands (like scroll, screenshot, show numbers, or workflows) execute locally; AI prompts use your configured provider.</p>
          </div>
        </div>`;
      return;
    }

    feed.replaceChildren();
    for (const msg of conv.messages) {
      if (msg.role === "user") {
        const row = document.createElement("div");
        row.className = "msg-user-row";
        const bubble = document.createElement("div");
        bubble.className = "msg-user-bubble";
        bubble.textContent = msg.text;
        row.appendChild(bubble);
        feed.appendChild(row);
      } else {
        const row = document.createElement("div");
        row.className = "msg-vex-row";
        const avatar = document.createElement("div");
        avatar.className = "orb-avatar";
        const img = document.createElement("img");
        img.src = "../assets/vex_orb_core.jpg";
        img.alt = "VEX";
        avatar.appendChild(img);

        const body = document.createElement("div");
        body.className = "msg-vex-body";
        const meta = document.createElement("div");
        meta.className = "msg-vex-meta";
        const author = document.createElement("span");
        author.className = "msg-vex-author";
        author.textContent = "VEX";
        const time = document.createElement("span");
        time.className = "msg-vex-time";
        time.textContent = "· " + msg.time;
        meta.append(author, time);

        const text = document.createElement("p");
        text.className = "msg-vex-text chat-prose";
        text.textContent = msg.text;
        body.append(meta, text);

        if (msg.text && msg.status !== "streaming") {
          const actions = document.createElement("div");
          actions.className = "msg-actions-row";
          const saveMemBtn = document.createElement("button");
          saveMemBtn.type = "button";
          saveMemBtn.className = "pill-btn sm";
          saveMemBtn.textContent = "Save Note";
          saveMemBtn.onclick = async () => {
            saveMemBtn.disabled = true;
            try {
              await sky.invoke("aiSaveMemory", {
                approved: true,
                scope: "global",
                content: msg.text,
                sourceConvId: activeConversationId,
              });
              saveMemBtn.textContent = "Saved to Memory";
              refreshMemories();
            } catch (err) {
              saveMemBtn.disabled = false;
              saveMemBtn.textContent =
                "Blocked: " +
                err.message
                  .replace(/^Error invoking remote method '[^']+': Error: /, "")
                  .slice(0, 48);
            }
          };
          actions.appendChild(saveMemBtn);
          body.appendChild(actions);
        }

        if (msg.steps?.length) {
          const card = document.createElement("article");
          card.className = "glass-card glass-specular";
          const head = document.createElement("div");
          head.className = "card-header";
          const h = document.createElement("h2");
          h.className = "headline-serif";
          h.innerHTML = "Task <em>Breakdown</em>";
          const count = document.createElement("span");
          count.className = "inspector-label tabular-nums";
          count.textContent = msg.steps.length + " step(s)";
          head.append(h, count);

          const track = document.createElement("div");
          track.className = "progress-track";
          const fill = document.createElement("div");
          fill.className = "progress-fill success";
          fill.style.width = "100%";
          track.appendChild(fill);

          const list = document.createElement("div");
          list.className = "step-list";
          for (const st of msg.steps) {
            const srow = document.createElement("div");
            srow.className = "step-row";
            const left = document.createElement("div");
            left.className = "step-left";
            const label = document.createElement("span");
            label.textContent = st;
            left.appendChild(label);
            srow.appendChild(left);
            list.appendChild(srow);
          }
          card.append(head, track, list);
          body.appendChild(card);
        }

        row.append(avatar, body);
        feed.appendChild(row);
      }
    }
    feed.scrollTop = feed.scrollHeight;
  }

  async function appendChatMessage(role, text, extra = {}) {
    let conv = getActiveConversation();
    if (!conv) conv = await createConversation(text.slice(0, 42));
    if (role === "user" && conv.messages.length === 0) {
      conv.title = text.slice(0, 42);
      renderRecentHistory();
    }
    const msg = { role, text, time: formatTime(), ...extra };
    conv.messages.push(msg);
    renderConversation();
    return msg;
  }

  function appendSecondaryChat(feedId, role, text) {
    const feed = $(feedId);
    if (!feed) return null;
    let row;
    if (role === "user") {
      row = document.createElement("div");
      row.className = "msg-user-row";
      const bubble = document.createElement("div");
      bubble.className = "msg-user-bubble";
      bubble.style.padding = "10px 14px";
      bubble.style.fontSize = "13px";
      bubble.textContent = text;
      row.appendChild(bubble);
      feed.appendChild(row);
    } else {
      row = document.createElement("div");
      row.className = "msg-vex-row";
      const avatar = document.createElement("div");
      avatar.className = "orb-avatar sm";
      const img = document.createElement("img");
      img.src = "../assets/vex_orb_core.jpg";
      img.alt = "VEX";
      avatar.appendChild(img);
      const body = document.createElement("div");
      body.className = "msg-vex-body";
      const p = document.createElement("p");
      p.className = "msg-vex-text chat-prose";
      p.style.fontSize = "13px";
      p.textContent = text;
      body.appendChild(p);
      row.append(avatar, body);
      feed.appendChild(row);
    }
    feed.scrollTop = feed.scrollHeight;
    return row;
  }

  function setOrbState(state, customLabel) {
    const labels = {
      idle: "VEX is ready · Local control",
      listening: "Listening for voice command…",
      thinking: "Processing locally…",
      executing: "Executing desktop control…",
    };
    const isActive = state !== "idle";
    $("orbStatusLabel").textContent =
      customLabel || labels[state] || labels.idle;
    $("orbRing2").classList.toggle("orb-ring-active", isActive);
    $("orbRing2").classList.toggle("orb-ring-idle", !isActive);
    $("orbRing3").classList.toggle("orb-ring-active", isActive);
    $("orbRing3").classList.toggle("orb-ring-idle", !isActive);
    document.querySelectorAll(".orb-state-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.orbState === state);
    });
  }

  function updateInspectorForView(view) {
    const inspector = $("rightInspector");
    const toggleBtn = $("toggleInspectorBtn");
    const shouldHideByDefault = view === "home" || view === "settings";
    if (!inspector.dataset.userToggled) {
      inspector.hidden = shouldHideByDefault;
    }
    toggleBtn.classList.toggle("active", !inspector.hidden);

    if (view === "computer") {
      $("inspectorTitle").textContent = "Execution Inspector";
      $("inspectorPrimaryLabel").textContent = "Target Desktop";
      $("inspectorPrimaryValue").textContent =
        $("computerStageTag").textContent || "macOS Primary Display";
    } else if (view === "study") {
      $("inspectorTitle").textContent = "Key Points & Notes";
      $("inspectorPrimaryLabel").textContent = "Active Document";
      $("inspectorPrimaryValue").textContent =
        $("studyDocTitle").textContent || "No document selected";
    } else if (view === "developer") {
      $("inspectorTitle").textContent = "Dev Context";
      $("inspectorPrimaryLabel").textContent = "Selected Project";
      $("inspectorPrimaryValue").textContent =
        $("devFolderLabel").textContent || "No folder selected";
    } else if (view === "settings") {
      $("inspectorTitle").textContent = "Runtime Telemetry";
      $("inspectorPrimaryLabel").textContent = "Mode";
      $("inspectorPrimaryValue").textContent = "Local-first configuration";
    } else {
      $("inspectorTitle").textContent =
        view === "conversation" ? "Task Context" : "System Context";
      $("inspectorPrimaryLabel").textContent = "Current Task";
      const conv = getActiveConversation();
      $("inspectorPrimaryValue").textContent =
        conv?.title || "Waiting for command";
    }
    renderActionLog();
  }

  function renderActionLog() {
    const box = $("inspectorActionLog");
    if (activeView === "study") {
      box.replaceChildren();
      for (const note of studyNotes.slice(0, 4)) {
        const p = document.createElement("span");
        p.style.fontFamily = "var(--vex-font-sans)";
        p.style.fontSize = "12px";
        p.textContent = "• " + note.text;
        box.appendChild(p);
      }
      return;
    }
    if (!actionLog.length) {
      box.innerHTML = "<span>No actions executed yet</span>";
      return;
    }
    box.replaceChildren();
    for (const entry of actionLog.slice(0, 6)) {
      const span = document.createElement("span");
      span.style.overflow = "hidden";
      span.style.textOverflow = "ellipsis";
      span.style.whiteSpace = "nowrap";
      span.textContent = entry;
      box.appendChild(span);
    }
  }

  function recordAction(text) {
    if (!text) return;
    actionLog.unshift(text);
    actionLog = actionLog.slice(0, 12);
    renderActionLog();
  }

  function switchView(view) {
    if (!views.includes(view)) return;
    activeView = view;
    for (const v of views) {
      $("view-" + v).hidden = v !== view;
    }
    document.querySelectorAll(".nav-item[data-view]").forEach((el) => {
      el.classList.toggle("active", el.dataset.view === view);
    });
    $("breadcrumbCurrent").textContent = viewTitles[view];
    updateInspectorForView(view);
    if (view === "settings" || view === "computer") {
      refreshSettings();
    }
  }

  $("toggleSidebarBtn").onclick = () => {
    $("leftSidebar").toggleAttribute("hidden");
  };
  $("toggleInspectorBtn").onclick = () => {
    const inspector = $("rightInspector");
    inspector.dataset.userToggled = "1";
    inspector.toggleAttribute("hidden");
    $("toggleInspectorBtn").classList.toggle("active", !inspector.hidden);
  };
  $("openQuickBarBtn").onclick = () => sky.send("toggleBar");
  $("memoryPillBtn").onclick = () => {
    switchView("settings");
    switchSettingsTab("memory");
  };
  $("newConversationBtn").onclick = () => {
    createConversation("New conversation");
    switchView("conversation");
    $("chatPromptInput").focus();
  };
  $("chatClearBtn").onclick = () => {
    createConversation("New conversation");
    $("chatPromptInput").focus();
  };

  document.querySelectorAll("[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });
  document.querySelectorAll("[data-goto-view]").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.gotoView));
  });
  document.querySelectorAll(".orb-state-btn").forEach((btn) => {
    btn.addEventListener("click", () => setOrbState(btn.dataset.orbState));
  });

  // Submitting commands to Computer Mode or local AI streaming chat
  let replyTarget = "conversation";

  async function sendLocalChat(text, target = "conversation") {
    const ephemeral = Boolean($("chatEphemeralToggle")?.checked);
    let contextText = "";
    let convId = null;

    if (target === "conversation") {
      let conv = getActiveConversation();
      if (!conv && !ephemeral) {
        conv = await createConversation(text.slice(0, 48));
      }
      if (!conv && ephemeral) {
        conv = {
          id: "ephemeral-" + Date.now(),
          title: text.slice(0, 48),
          messages: [],
          ephemeral: true,
        };
        conversations.unshift(conv);
        activeConversationId = conv.id;
      }
      convId = ephemeral ? null : conv.id;
      await appendChatMessage("user", text);
      await appendChatMessage("vex", "Thinking locally…", {
        status: "streaming",
      });
      switchView("conversation");
    } else if (target === "study") {
      appendSecondaryChat("studyChatFeed", "user", text);
      if (studyDocLoaded) {
        contextText = `${$("studyDocTitle").textContent}\n${$("studyDocBody1").textContent}`;
      }
      activeStream.secondaryBubble = appendSecondaryChat(
        "studyChatFeed",
        "vex",
        "Thinking locally…",
      );
    } else if (target === "developer") {
      appendSecondaryChat("devChatFeed", "user", text);
      if (devFileLoaded) {
        contextText =
          $("devCodeTitle").textContent +
          "\n" +
          Array.from(
            $("devCodeBody").querySelectorAll(".code-line > span:last-child"),
          )
            .map((s) => s.textContent)
            .join("\n");
      }
      activeStream.secondaryBubble = appendSecondaryChat(
        "devChatFeed",
        "vex",
        "Thinking locally…",
      );
    }

    activeStream.active = true;
    activeStream.target = target;
    activeStream.conversationId = convId;
    $("chatStopBtn").hidden = false;
    setOrbState("thinking", "Generating locally…");
    $("globalStatusText").textContent = "Generating · Local AI";
    $("globalStatusDot").className = "dot primary";

    const reqId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    try {
      const result = await sky.invoke("aiChatSend", {
        conversationId: convId,
        prompt: text,
        mode: target === "conversation" ? "home" : target,
        contextText,
        ephemeral,
        clientRequestId: reqId,
      });
      if (result?.conversationId && !ephemeral) {
        activeConversationId = result.conversationId;
        await loadPersistedConversations(result.conversationId);
      }
    } catch (error) {
      const msg = error.message.replace(
        /^Error invoking remote method '[^']+': Error: /,
        "",
      );
      if (target === "conversation") {
        const conv = getActiveConversation();
        const last = conv?.messages[conv.messages.length - 1];
        if (last && last.role === "vex" && last.status === "streaming") {
          last.text = msg;
          last.status = "error";
          renderConversation();
        }
      } else if (activeStream.secondaryBubble) {
        const p = activeStream.secondaryBubble.querySelector(".chat-prose");
        if (p) p.textContent = msg;
      }
    } finally {
      activeStream.active = false;
      activeStream.secondaryBubble = null;
      $("chatStopBtn").hidden = !lastBusy && !currentVoice;
      setOrbState(currentVoice ? "listening" : "idle");
      $("globalStatusText").textContent = "VEX Ready · Local";
      $("globalStatusDot").className = "dot";
      refreshMemory();
    }
  }

  async function runAgentTaskFromChat(text) {
    const ephemeral = Boolean($("chatEphemeralToggle")?.checked);
    let conv = getActiveConversation();
    if (!conv && !ephemeral) {
      conv = await createConversation(text.slice(0, 48));
    }
    if (!conv && ephemeral) {
      conv = {
        id: "ephemeral-" + Date.now(),
        title: text.slice(0, 48),
        messages: [],
        ephemeral: true,
      };
      conversations.unshift(conv);
      activeConversationId = conv.id;
    }
    const convId = ephemeral ? null : conv.id;
    await appendChatMessage("user", text);
    const botMsg = await appendChatMessage("vex", "Planning desktop task…", {
      status: "streaming",
      steps: [],
    });
    switchView("conversation");

    activeStream.active = true;
    activeStream.target = "conversation";
    activeStream.conversationId = convId;
    activeStream.agentMode = true;
    $("chatStopBtn").hidden = false;
    setOrbState("executing", "Orchestrating desktop task…");
    $("globalStatusText").textContent = "Executing · Desktop Agent";
    $("globalStatusDot").className = "dot primary";

    try {
      const result = await sky.invoke("agentRunTask", {
        goal: text,
        conversationId: convId,
        ephemeral,
      });
      if (botMsg) {
        botMsg.text = result.summary || "Task completed.";
        botMsg.status =
          result.status === "STOPPED"
            ? "cancelled"
            : result.status === "FAILED" || result.status === "BLOCKED"
              ? "error"
              : "complete";
        botMsg.steps = (result.snapshot?.steps || []).map(
          (s) => `${s.status === "completed" ? "✓" : "•"} ${s.description}`,
        );
        renderConversation();
      }
      if (result?.conversationId && !ephemeral) {
        activeConversationId = result.conversationId;
        await loadPersistedConversations(result.conversationId);
      }
    } catch (error) {
      const msg = error.message.replace(
        /^Error invoking remote method '[^']+': Error: /,
        "",
      );
      if (botMsg) {
        botMsg.text = msg;
        botMsg.status = "error";
        renderConversation();
      }
    } finally {
      activeStream.active = false;
      activeStream.agentMode = false;
      $("chatStopBtn").hidden = !lastBusy && !currentVoice;
      setOrbState(currentVoice ? "listening" : "idle");
      $("globalStatusText").textContent = "VEX Ready · Local";
      $("globalStatusDot").className = "dot";
      refreshMemory();
    }
  }

  async function submitCommand(raw, target = "conversation") {
    const text = raw.trim();
    if (!text) return;
    replyTarget = target;
    recordAction("cmd: " + text);

    if (
      target === "conversation" &&
      (currentPrefs?.provider === "ollama" || !currentPrefs?.provider)
    ) {
      const cls = await sky
        .invoke("agentClassify", text)
        .catch(() => ({ intent: "information" }));
      if (cls?.intent === "desktop_task") {
        runAgentTaskFromChat(text);
        return;
      }
      sendLocalChat(text, target);
      return;
    }

    if (
      target !== "computer" &&
      (currentPrefs?.provider === "ollama" || !currentPrefs?.provider)
    ) {
      sendLocalChat(text, target);
      return;
    }

    if (target === "conversation") {
      appendChatMessage("user", text);
      switchView("conversation");
    } else if (target === "study") {
      appendSecondaryChat("studyChatFeed", "user", text);
    } else if (target === "developer") {
      appendSecondaryChat("devChatFeed", "user", text);
    }
    pendingUserPrompt = text;
    setOrbState("thinking");
    sky.send("command", text);
  }

  $("homeComposerForm").onsubmit = (e) => {
    e.preventDefault();
    const val = $("homePromptInput").value;
    $("homePromptInput").value = "";
    submitCommand(val, "conversation");
  };
  $("chatComposerForm").onsubmit = (e) => {
    e.preventDefault();
    const val = $("chatPromptInput").value;
    $("chatPromptInput").value = "";
    submitCommand(val, "conversation");
  };
  $("computerCommandForm").onsubmit = (e) => {
    e.preventDefault();
    const val = $("computerCommandInput").value;
    $("computerCommandInput").value = "";
    submitCommand(val, "computer");
  };
  $("studyComposerForm").onsubmit = (e) => {
    e.preventDefault();
    const val = $("studyPromptInput").value;
    $("studyPromptInput").value = "";
    submitCommand(val, "study");
  };
  $("devComposerForm").onsubmit = (e) => {
    e.preventDefault();
    const val = $("devPromptInput").value;
    $("devPromptInput").value = "";
    submitCommand(val, "developer");
  };

  $("homeVoiceBtn").onclick = () => sky.send("toggleBarVoice");
  $("chatVoiceBtn").onclick = () => sky.send("toggleBarVoice");
  $("homeAttachBtn").onclick = () => switchView("study");
  $("chatStopBtn").onclick = () => {
    if (activeStream.agentMode)
      sky.invoke("agentStop", "Cancelled by user").catch(() => {});
    if (activeStream.active) sky.invoke("aiChatCancel").catch(() => {});
    sky.send("stop");
  };
  $("compStopBtn").onclick = () => {
    sky.invoke("agentStop", "Stopped in Computer Mode").catch(() => {});
    sky.send("stop");
  };
  $("compPauseBtn").onclick = () => {
    if (
      latestAgentState.current &&
      ["EXECUTING", "OBSERVING", "PLANNING"].includes(
        latestAgentState.current.status,
      )
    ) {
      sky.invoke("agentPause").catch(() => {});
      return;
    }
    sky.send("stop");
  };

  $("compShowNumbersBtn").onclick = () =>
    submitCommand("show numbers", "computer");
  $("compHideNumbersBtn").onclick = () =>
    submitCommand("hide numbers", "computer");
  $("compScreenshotBtn").onclick = async () => {
    const shot = await sky.invoke("capturePreview").catch(() => null);
    if (shot?.dataUrl) {
      $("computerIdlePreview").hidden = true;
      $("computerCapturedImg").src = shot.dataUrl;
      $("computerCapturedImg").hidden = false;
      $("computerStageTag").textContent = `${shot.width}×${shot.height}`;
      recordAction(`capture_preview (${shot.width}×${shot.height})`);
    } else {
      submitCommand("screenshot", "computer");
    }
  };

  $("computerApproveBtn").onclick = () => {
    $("computerApprovalCard").hidden = true;
    if (latestAgentState.current?.status === "AWAITING_APPROVAL") {
      sky
        .invoke(
          "agentApprove",
          true,
          latestAgentState.current?.approvalPending?.token,
        )
        .catch(() => {});
    } else {
      sky.send("reviewDecision", true, reviewToken);
    }
  };
  $("computerDenyBtn").onclick = () => {
    $("computerApprovalCard").hidden = true;
    if (latestAgentState.current?.status === "AWAITING_APPROVAL") {
      sky
        .invoke(
          "agentApprove",
          false,
          latestAgentState.current?.approvalPending?.token,
        )
        .catch(() => {});
    } else {
      sky.send("reviewDecision", false, reviewToken);
    }
  };

  function renderAgentState(snap) {
    if (!snap) return;
    latestAgentState = snap;
    const cur = snap.current;
    const activeStatuses = [
      "PLANNING",
      "EXECUTING",
      "OBSERVING",
      "AWAITING_APPROVAL",
      "PAUSED",
    ];
    const isRunning = Boolean(cur && activeStatuses.includes(cur.status));
    const total = cur?.steps?.length || 0;
    const stepNum =
      cur && cur.currentStepIndex >= 0
        ? Math.min(total, cur.currentStepIndex + 1)
        : 0;

    $("tasksActiveGoal").textContent = cur
      ? cur.goal
      : "No active desktop agent task";
    const badge = $("tasksStatusBadge");
    badge.textContent = cur ? cur.status : "IDLE";
    badge.className =
      "status-chip " +
      (cur?.status === "COMPLETED"
        ? "ready"
        : cur?.status === "FAILED" ||
            cur?.status === "STOPPED" ||
            cur?.status === "BLOCKED"
          ? "error"
          : cur?.status === "PARTIALLY_COMPLETED" || isRunning
            ? "warning"
            : "");
    $("tasksStepCounter").textContent = `Step ${stepNum} / ${total}`;
    $("tasksActiveApp").textContent = `Active app: ${cur?.activeApp || "—"}`;
    const pct =
      cur?.status === "COMPLETED"
        ? 100
        : total > 0
          ? Math.round(
              (cur.steps.filter((s) => s.status === "completed").length /
                total) *
                100,
            )
          : 0;
    $("tasksProgressFill").style.width = pct + "%";

    $("tasksPauseBtn").disabled =
      !cur || !["EXECUTING", "OBSERVING"].includes(cur.status);
    $("tasksResumeBtn").disabled = !cur || cur.status !== "PAUSED";
    $("tasksStopBtn").disabled = !isRunning;
    $("tasksCancelBtn").disabled = !isRunning;

    const approval = cur?.approvalPending;
    if (cur?.status === "AWAITING_APPROVAL" && approval) {
      $("tasksApprovalBanner").hidden = false;
      $("tasksApprovalReason").textContent =
        approval.reason || "Approval Required";
      $("tasksApprovalDetails").textContent = approval.details || "";
      $("computerApprovalCard").hidden = false;
      $("computerApprovalTitle").textContent =
        approval.reason || "Approval Required";
      $("computerApprovalDetails").textContent = approval.details || "";
    } else {
      $("tasksApprovalBanner").hidden = true;
    }

    if (cur?.error) {
      $("tasksErrorBox").hidden = false;
      $("tasksErrorBox").textContent = cur.error;
    } else {
      $("tasksErrorBox").hidden = true;
    }

    $("tasksPlanCount").textContent = `${total} step(s)`;
    const stepsEl = $("tasksStepsList");
    if (!cur?.steps?.length) {
      stepsEl.innerHTML =
        '<span class="recent-empty">Run a desktop instruction from Home or Conversation to view step progress.</span>';
    } else {
      stepsEl.replaceChildren();
      for (const s of cur.steps) {
        const row = document.createElement("div");
        row.className = "step-row";
        const left = document.createElement("div");
        left.className = "step-left";
        const label = document.createElement("span");
        label.textContent = `${s.index + 1}. ${s.description}`;
        left.appendChild(label);
        const stateTag = document.createElement("span");
        stateTag.className =
          "status-chip " +
          (s.status === "completed"
            ? "ready"
            : s.status === "failed"
              ? "error"
              : s.status === "running" || s.status === "awaiting_approval"
                ? "warning"
                : "");
        stateTag.textContent = s.status;
        row.append(left, stateTag);
        stepsEl.appendChild(row);
      }
    }

    const actionsEl = $("tasksRecentActions");
    if (!cur?.recentActions?.length) {
      actionsEl.innerHTML = "<span>No recent actions</span>";
    } else {
      actionsEl.replaceChildren();
      for (const entry of cur.recentActions) {
        const span = document.createElement("span");
        span.textContent = entry;
        actionsEl.appendChild(span);
      }
    }

    const histEl = $("tasksHistoryList");
    if (!snap.history?.length) {
      histEl.innerHTML =
        '<span class="recent-empty">No completed tasks yet</span>';
    } else {
      histEl.replaceChildren();
      for (const h of snap.history.slice(0, 8)) {
        const row = document.createElement("div");
        row.className = "installed-model-row";
        const meta = document.createElement("div");
        meta.className = "installed-model-meta";
        const title = document.createElement("strong");
        title.style.fontSize = "13px";
        title.textContent = h.goal;
        const sub = document.createElement("span");
        sub.className = "inspector-label";
        sub.textContent = `${h.stepCount} steps · ${h.activeApp || "Desktop"}`;
        meta.append(title, sub);
        const st = document.createElement("span");
        st.className =
          "status-chip " +
          (h.status === "COMPLETED"
            ? "ready"
            : h.status === "FAILED"
              ? "error"
              : "");
        st.textContent = h.status;
        row.append(meta, st);
        histEl.appendChild(row);
      }
    }

    // Mirror active task state into Computer Mode Execution Inspector
    if (cur) {
      $("inspectorState").textContent = cur.status;
      $("inspectorPrimaryValue").textContent = cur.activeApp
        ? `${cur.activeApp} — ${cur.goal.slice(0, 40)}`
        : cur.goal.slice(0, 60);
      if (cur.recentActions?.length) {
        actionLog = [...cur.recentActions.slice(0, 12)];
        renderActionLog();
      }
      if (activeStream.agentMode && activeStream.target === "conversation") {
        const conv = getActiveConversation();
        const last = conv?.messages[conv.messages.length - 1];
        if (last && last.role === "vex" && last.status === "streaming") {
          const runningStep = cur.steps[cur.currentStepIndex];
          last.text = runningStep
            ? `Running step ${stepNum}/${total}: ${runningStep.description}`
            : `Orchestrating (${cur.status})…`;
          last.steps = cur.steps.map(
            (s) =>
              `${s.status === "completed" ? "✓" : s.status === "running" ? "→" : s.status === "failed" ? "✕" : "•"} ${s.description}`,
          );
          renderConversation();
        }
      }
    }
  }

  $("tasksPauseBtn").onclick = () => sky.invoke("agentPause").catch(() => {});
  $("tasksResumeBtn").onclick = () => sky.invoke("agentResume").catch(() => {});
  $("tasksStopBtn").onclick = () => {
    sky.invoke("agentStop", "Stopped in Tasks & Activity").catch(() => {});
    sky.send("stop");
  };
  $("tasksCancelBtn").onclick = () => {
    sky.invoke("agentStop", "Cancelled in Tasks & Activity").catch(() => {});
    sky.send("stop");
  };
  $("tasksApproveBtn").onclick = () =>
    sky
      .invoke(
        "agentApprove",
        true,
        latestAgentState.current?.approvalPending?.token,
      )
      .catch(() => {});
  $("tasksDenyBtn").onclick = () =>
    sky
      .invoke(
        "agentApprove",
        false,
        latestAgentState.current?.approvalPending?.token,
      )
      .catch(() => {});

  // Study Mode UI controls
  const studySamples = {
    pdf: {
      kind: "PDF Document · Sample Preview",
      title: "Grouped-Query <em>Attention</em> on Unified Memory",
      body1:
        "Standard multi-head attention scales key-value (KV) cache memory linearly with context length and head count. On unified-memory laptops with strict RAM ceilings, this bottleneck limits concurrent background tasks.",
      quote:
        "Grouped-Query Attention (GQA) shares a single key and value projection across groups of query heads, reducing KV cache footprint while preserving local reasoning accuracy.",
      body2:
        "Select a local PDF, PowerPoint, or Word file via Open File… to inspect file metadata here while full document extraction is prepared.",
    },
    pptx: {
      kind: "PPTX Presentation · Sample Preview",
      title: "Local-First <em>Architecture</em> Overview (Slides)",
      body1:
        "Slide deck outline preview. PowerPoint slide extraction is a UI placeholder in this stage until the Study document parser is implemented.",
      quote:
        "One model at a time on Apple Silicon keeps unified memory within the 5.5 GB warning threshold and 6.4 GB hard operational ceiling.",
      body2:
        "Use the Document Q&A panel on the right to ask conceptual questions while Study Mode document ingestion is built next.",
    },
    docx: {
      kind: "DOCX Notes · Sample Preview",
      title: "Engineering Lab <em>Notes</em> &amp; Summary",
      body1:
        "Word document preview placeholder. Real .docx parsing and structured section outlines will connect to the Study backend.",
      quote:
        "Local-first workflows preserve document privacy on disk without transmitting study materials to cloud APIs.",
      body2:
        "Click Save Note to keep session study points in the right-hand inspector.",
    },
  };
  document.querySelectorAll("[data-study-tab]").forEach((tab) => {
    tab.onclick = () => {
      document
        .querySelectorAll("[data-study-tab]")
        .forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      const sample = studySamples[tab.dataset.studyTab];
      if (sample) {
        $("studyDocKind").textContent = sample.kind;
        $("studyDocTitle").innerHTML = sample.title;
        $("studyDocBody1").textContent = sample.body1;
        $("studyDocQuote").textContent = sample.quote;
        $("studyDocBody2").textContent = sample.body2;
        updateInspectorForView("study");
      }
    };
  });
  $("studyOpenDocBtn").onclick = async () => {
    const file = await sky.invoke("selectDocument").catch(() => null);
    if (!file) return;
    studyDocLoaded = true;
    $("studyDocKind").textContent =
      `${file.ext.toUpperCase()} · ${file.sizeLabel}`;
    $("studyDocTitle").textContent = file.name;
    $("studyPageMeta").textContent = file.sizeLabel;
    if (file.previewText) {
      $("studyDocBody1").textContent = file.previewText;
      $("studyDocQuote").textContent = file.path;
      $("studyDocBody2").textContent =
        "Loaded plain-text preview from local disk.";
    } else {
      $("studyDocBody1").textContent = "Selected local file: " + file.path;
      $("studyDocQuote").textContent =
        "UI Placeholder: binary " +
        file.ext.toUpperCase() +
        " text extraction & local RAG indexing are scheduled for the Study backend phase.";
      $("studyDocBody2").textContent =
        "File size: " + file.sizeLabel + " · Ready for future Study parser.";
    }
    updateInspectorForView("study");
  };
  $("studySaveNoteBtn").onclick = () => {
    studyNotes.unshift({
      tag: "Saved",
      text:
        $("studyDocTitle").textContent +
        " — " +
        $("studyDocQuote").textContent.slice(0, 90),
    });
    updateInspectorForView("study");
  };
  document.querySelectorAll(".study-quick-btn").forEach((btn) => {
    btn.onclick = () => submitCommand(btn.dataset.studyPrompt, "study");
  });

  // Developer Mode UI controls
  $("devSelectFolderBtn").onclick = async () => {
    const folder = await sky.invoke("selectProjectFolder").catch(() => null);
    if (!folder) return;
    $("devFolderLabel").textContent = folder.name;
    $("devFooterStatus").textContent = folder.branch
      ? `Folder: ${folder.name} · branch ${folder.branch}`
      : `Folder: ${folder.name}`;
    updateInspectorForView("developer");
  };
  $("devSelectFileBtn").onclick = async () => {
    const file = await sky.invoke("selectCodeFile").catch(() => null);
    if (!file) return;
    devFileLoaded = true;
    $("devFileLabel").textContent = file.name;
    $("devCodeTitle").textContent = file.name;
    $("devCodeMeta").textContent = `${file.lineCount} lines`;
    const body = $("devCodeBody");
    body.replaceChildren();
    file.lines.forEach((line, idx) => {
      const row = document.createElement("div");
      row.className = "code-line dynamic";
      const num = document.createElement("span");
      num.className = "code-line-num";
      num.textContent = String(idx + 1);
      const code = document.createElement("span");
      code.textContent = line;
      row.append(num, code);
      body.appendChild(row);
    });
  };
  $("devRunTestsBtn").onclick = () => {
    $("devFooterStatus").textContent =
      "UI Placeholder · Automated test runner will be wired in Developer backend phase.";
    appendSecondaryChat(
      "devChatFeed",
      "vex",
      "Run Tests is currently a UI placeholder. Use the terminal or upcoming Developer backend task runner.",
    );
  };

  // Settings navigation & live bindings
  function switchSettingsTab(tabName) {
    document.querySelectorAll("[data-settings-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.settingsTab === tabName);
    });
    for (const name of [
      "general",
      "models",
      "memory",
      "voice",
      "permissions",
      "storage",
      "privacy",
    ]) {
      $("settings-tab-" + name).hidden = name !== tabName;
    }
  }
  document.querySelectorAll("[data-settings-tab]").forEach((btn) => {
    btn.onclick = () => switchSettingsTab(btn.dataset.settingsTab);
  });

  function renderMemoryMetrics() {
    const hardLimitGB = 6.4;
    const estBytes =
      latestMemory.estimatedCombinedBytes ?? latestMemory.rssBytes ?? 0;
    const electronBytes =
      latestMemory.electronBytes ?? latestMemory.rssBytes ?? 0;
    const ollamaAttrBytes = latestMemory.ollamaAttributedBytes ?? 0;
    const estGB = estBytes / (1024 * 1024 * 1024);
    const displayGB = estGB.toFixed(2);
    const totalPct = Math.max(2, Math.min(100, (estGB / hardLimitGB) * 100));
    const shellPct = Math.max(
      1,
      Math.min(100, (electronBytes / 1024 ** 3 / hardLimitGB) * 100),
    );
    const llmPct = Math.max(
      0,
      Math.min(
        100 - shellPct,
        (ollamaAttrBytes / 1024 ** 3 / hardLimitGB) * 100,
      ),
    );
    const status = latestMemory.status || "normal";
    const isWarn = status === "warning";
    const isBlocked = status === "blocked";

    $("headerMemoryText").textContent = `${displayGB} / 6.4 GB`;
    $("memTotalLabel").textContent = `${displayGB} / 6.4 GB (Est.)`;
    $("memStatusText").textContent = isBlocked
      ? "Hard Limit Reached · New Inference Blocked"
      : isWarn
        ? "Warning · Exceeds 5.5 GB Budget"
        : "Normal · Within 6.4 GB Workload Budget";
    $("memStatusText").className =
      "inspector-label " +
      (isBlocked ? "text-error" : isWarn ? "text-warning" : "text-success");

    $("memShellBar").style.width = shellPct.toFixed(1) + "%";
    $("memLlmBar").style.width = llmPct.toFixed(1) + "%";
    $("memLlmBar").className =
      "progress-fill" + (isBlocked || isWarn ? " warning" : "");

    const freePctText =
      latestMemory.systemPressure?.freePct != null
        ? `${latestMemory.systemPressure.freePct}%`
        : "--%";
    const eLabel = formatBytesLabel(electronBytes);
    const modelResBytes = latestMemory.modelResidencyBytes ?? 0;
    const ollamaProcBytes = latestMemory.ollamaProcessBytes ?? 0;
    $("memShellLegend").textContent =
      `Electron: ${eLabel} · Ollama Attributed: ${formatBytesLabel(ollamaAttrBytes)} · macOS Free: ${freePctText}`;

    const methodMap = {
      footprint: "macOS footprint",
      working_set_upper_bound: "Working set (upper bound)",
      rss_upper_bound: "Process RSS (upper bound)",
      not_running: "Not running",
      unavailable: "Unavailable",
    };
    $("memLiveChip").textContent = eLabel;
    $("memElectronDetail").textContent =
      `${latestMemory.electronProcessCount || 0} processes · ${methodMap[latestMemory.electronMethod] || latestMemory.electronMethod || "live"}`;

    $("memOllamaProcChip").textContent = latestMemory.ollamaProcessCount
      ? formatBytesLabel(ollamaProcBytes)
      : "Not running";
    $("memOllamaProcChip").className =
      "status-chip tabular-nums" +
      (latestMemory.ollamaProcessCount ? " ready" : "");
    $("memOllamaProcDetail").textContent = latestMemory.ollamaProcessCount
      ? `${latestMemory.ollamaProcessCount} process(es) · ${methodMap[latestMemory.ollamaMethod] || latestMemory.ollamaMethod}`
      : "No running Ollama server/runner process detected";

    if (latestMemory.activeModelName) {
      $("memModelResidencyChip").textContent = formatBytesLabel(modelResBytes);
      $("memModelResidencyChip").className = "status-chip ready tabular-nums";
      $("memModelResidencyDetail").textContent =
        `${latestMemory.activeModelName} (${formatBytesLabel(latestMemory.modelVramBytes || modelResBytes)} VRAM/Unified)`;
    } else {
      $("memModelResidencyChip").textContent = "Unloaded";
      $("memModelResidencyChip").className = "status-chip tabular-nums";
      $("memModelResidencyDetail").textContent = "No model resident in /api/ps";
    }

    const pLevel = latestMemory.systemPressure?.level || "normal";
    $("memPressureChip").textContent =
      latestMemory.systemPressure?.freePct != null
        ? `${latestMemory.systemPressure.freePct}% Free · ${pLevel}`
        : pLevel;
    $("memPressureChip").className =
      "status-chip tabular-nums " +
      (pLevel === "critical"
        ? "error"
        : pLevel === "warn"
          ? "warning"
          : "ready");
    $("memPressureDetail").textContent =
      `Source: ${latestMemory.systemPressure?.source || "system"}`;

    const banner = $("memAlertBanner");
    if (isWarn || isBlocked) {
      banner.hidden = false;
      const contribText = (latestMemory.contributors || [])
        .filter((c) => c.bytes > 0)
        .map((c) => `${c.label}: ${formatBytesLabel(c.bytes)}`)
        .join(" · ");
      $("memAlertMessage").textContent =
        (isBlocked
          ? "6.4 GB Hard Limit reached — inference paused until memory drops below recovery threshold. "
          : "5.5 GB Warning — memory pressure rising. ") +
        (contribText ? `Contributors: ${contribText}` : "");
      $("memEmergencyUnloadBtn").hidden = !latestMemory.activeModelName;
    } else {
      banner.hidden = true;
    }

    $("inspectorMemValue").textContent = `${displayGB} / 6.4 GB (Est.)`;
    $("inspectorMemBar").style.width = totalPct.toFixed(1) + "%";
    $("inspectorMemBar").className =
      "progress-fill" + (isBlocked || isWarn ? " warning" : "");
    $("inspectorMemNote").textContent = latestMemory.activeModelName
      ? `Active: ${latestMemory.activeModelName} · ${pLevel} pressure`
      : `Electron live · Model unloaded · ${pLevel} pressure`;
  }

  async function refreshMemory() {
    const info = await sky.invoke("memoryMetrics").catch(() => null);
    if (info) {
      latestMemory = info;
      renderMemoryMetrics();
    }
  }
  refreshMemory();
  setInterval(refreshMemory, 5000);

  $("memEmergencyUnloadBtn").onclick = async () => {
    $("memEmergencyUnloadBtn").disabled = true;
    try {
      await sky.invoke("aiUnloadModel");
      await refreshMemory();
      await syncModelControls();
    } finally {
      $("memEmergencyUnloadBtn").disabled = false;
    }
  };

  const decisionRoles = ["Planner", "Verifier"];
  const decisionFields = {
    Model: "model",
    Context: "contextLength",
    Temp: "temperature",
    Timeout: "timeoutMs",
  };
  function fillDecisionModels(value) {
    for (const role of decisionRoles) {
      for (const [suffix, key] of Object.entries(decisionFields))
        $("wsDecision" + role + suffix).value = value[role.toLowerCase()][key];
    }
  }
  sky
    .invoke("decisionModels")
    .then(fillDecisionModels)
    .catch(() => {});
  $("wsSaveDecisionModels").onclick = async () => {
    const button = $("wsSaveDecisionModels");
    button.disabled = true;
    try {
      const value = Object.fromEntries(
        decisionRoles.map((role) => [
          role.toLowerCase(),
          Object.fromEntries(
            Object.entries(decisionFields).map(([suffix, key]) => [
              key,
              $("wsDecision" + role + suffix).value,
            ]),
          ),
        ]),
      );
      fillDecisionModels(await sky.invoke("decisionModels", value));
      $("wsDecisionStatus").textContent = "Agent models saved";
    } catch (error) {
      $("wsDecisionStatus").textContent = error.message.replace(
        /^Error invoking remote method '[^']+': Error: /,
        "",
      );
    } finally {
      button.disabled = false;
    }
  };

  async function refreshSettings() {
    const s = await sky.invoke("settings").catch(() => null);
    if (!s || (currentPrefs?.revision ?? -1) > (s.revision ?? 0)) return;
    currentPrefs = s;
    const providerLabel = s.provider || "Not configured";
    const modelLabel = s.models?.[s.provider] || "";
    $("globalModelMeta").textContent =
      "· " + (modelLabel ? `${providerLabel} (${modelLabel})` : providerLabel);
    $("homeProviderBadge").textContent = modelLabel || providerLabel;
    $("chatProviderBadge").textContent = modelLabel || providerLabel;

    $("wsShortcut").textContent = s.shortcut || "Ctrl + Space";
    $("wsStartAtLogin").checked = !!s.startAtLogin;
    $("wsStartAtLogin").disabled =
      !s.startAtLoginAvailable || !!s.startAtLoginError;
    $("wsPointerMode").value = s.pointerMode || "sensitive";
    $("wsSlow").checked = !!s.slow;
    $("wsPreferences").value = s.preferences || "";
    $("wsReviewMode").value = s.reviewMode || "all";
    $("wsShareControls").checked = !!s.shareControls;
    $("wsAutoListen").checked = !!s.autoListen;

    const langSelect = $("wsLanguage");
    if (langSelect.options.length === 0 && Array.isArray(s.languages)) {
      langSelect.replaceChildren(
        new Option("Automatic · Match my request", "auto"),
        ...s.languages.map(({ id, label }) => new Option(label, id)),
      );
    }
    langSelect.value = s.language || "auto";

    $("wsProvider").value = s.provider || "ollama";
    syncModelControls();
    renderPermissions(s.permissions);

    const storage = await sky.invoke("storageInfo").catch(() => null);
    if (storage) {
      $("wsUserDataPath").textContent = storage.path;
      $("wsUserDataSize").textContent = storage.sizeLabel;
      if (storage.database) {
        $("wsDbPath").textContent = storage.database.dbPath;
        $("wsDbSize").textContent = storage.database.sizeLabel;
        $("wsDbIntegrity").textContent = storage.database.integrityOk
          ? `v${storage.database.schemaVersion} · Verified`
          : "Integrity Error";
        $("wsDbIntegrity").className =
          "status-chip " + (storage.database.integrityOk ? "ready" : "error");
      }
      if (storage.ollamaModels) {
        $("wsOllamaModelsPath").textContent = storage.ollamaModels.path;
        $("wsOllamaModelsSize").textContent = storage.ollamaModels.exists
          ? storage.ollamaModels.sizeLabel
          : "0 MB";
        let storageBadge = "Internal SSD";
        let badgeClass = "status-chip";
        if (storage.ollamaModels.externalVolume) {
          storageBadge = storage.ollamaModels.volumeMounted
            ? "External SSD (Mounted)"
            : "External SSD (Unmounted)";
          badgeClass =
            "status-chip " +
            (storage.ollamaModels.volumeMounted ? "ready" : "warning");
        } else if (!storage.ollamaModels.exists) {
          storageBadge = "Directory Not Created";
        }
        $("wsOllamaStorageBadge").textContent = storageBadge;
        $("wsOllamaStorageBadge").className = badgeClass;
      }
    }
    refreshMemories();
  }

  async function refreshMemories() {
    const list = await sky.invoke("aiListMemories").catch(() => []);
    const container = $("wsMemoryList");
    if (!container) return;
    if (!Array.isArray(list) || !list.length) {
      container.innerHTML =
        '<span class="recent-empty">No approved memories stored yet</span>';
      return;
    }
    container.replaceChildren();
    for (const item of list) {
      const row = document.createElement("div");
      row.className = "installed-model-row";
      const meta = document.createElement("div");
      meta.className = "installed-model-meta";
      const text = document.createElement("span");
      text.style.fontSize = "13px";
      text.textContent = item.content;
      const sub = document.createElement("span");
      sub.className = "inspector-label";
      sub.textContent = `${item.scope} · ${formatDbTime(item.updatedAt)}`;
      meta.append(text, sub);
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "pill-btn sm danger";
      delBtn.textContent = "Delete";
      delBtn.onclick = async () => {
        await sky.invoke("aiDeleteMemory", item.id).catch(() => {});
        refreshMemories();
      };
      row.append(meta, delBtn);
      container.appendChild(row);
    }
  }
  $("wsRefreshMemoriesBtn").onclick = () => refreshMemories();

  function renderLifecycleState(lifecycle, connStatus) {
    if (connStatus) {
      $("wsOllamaConnText").textContent = connStatus.running
        ? `Running v${connStatus.version || "local"} on ${connStatus.endpoint}`
        : connStatus.error || "Ollama offline";
      $("wsOllamaConnChip").textContent = connStatus.running
        ? "Online"
        : connStatus.installed
          ? "Offline"
          : "Not Installed";
      $("wsOllamaConnChip").className =
        "status-chip " + (connStatus.running ? "ready" : "warning");
      $("sidebarRuntimeText").textContent = connStatus.running
        ? lifecycle?.activeModel
          ? `Ollama Ready · ${lifecycle.activeModel}`
          : "Ollama Online · Idle"
        : "Ollama Offline · Apple Silicon";
      $("sidebarRuntimeDot").className =
        "dot" + (connStatus.running ? "" : " warning");
    }
    if (lifecycle) {
      const chip = $("wsLifecycleChip");
      chip.textContent = lifecycle.state;
      chip.className =
        "status-chip " +
        (lifecycle.state === "READY"
          ? "ready"
          : lifecycle.state === "ERROR"
            ? "error"
            : lifecycle.state === "LOADING" || lifecycle.state === "UNLOADING"
              ? "warning"
              : "");
      $("wsLifecycleDetail").textContent = lifecycle.activeModel
        ? `Loaded in memory: ${lifecycle.activeModel}`
        : lifecycle.lastError || "No Ollama model currently loaded in memory";
      $("wsUnloadModelBtn").disabled = !lifecycle.activeModel || lifecycle.busy;
      $("wsLoadModelBtn").disabled = !!lifecycle.busy;
    }
  }

  async function syncModelControls() {
    if (!currentPrefs) return;
    const provider = $("wsProvider").value;
    $("wsBaseUrlRow").hidden = provider !== "custom";
    $("wsKeyRow").hidden = ["ollama", "studio", "minicpm", "chatgpt"].includes(
      provider,
    );
    $("wsBaseUrlInput").value = currentPrefs.customBaseUrl || "";
    const select = $("wsModelSelect");
    const custom = $("wsCustomModelInput");
    const saved = currentPrefs.models?.[provider] || "";
    $("wsOllamaLifecycleCard").hidden = provider !== "ollama";

    if (provider === "ollama") {
      $("wsLocalStatusText").textContent = "Querying local Ollama…";
      const data = await sky
        .invoke("aiRefreshModels", true)
        .catch(() => ({ models: [], error: "Unavailable" }));
      latestAiStatus = data;
      renderLifecycleState(data?.lifecycle, data?.status);
      const list = (data?.models || []).map((m) => m.name);
      $("wsLocalStatusText").textContent = data?.error
        ? data.error
        : `${list.length} local model(s) ready`;
      const optionsList = list.length ? list : saved ? [saved] : [];
      select.replaceChildren(
        ...optionsList.map((id) => new Option(id, id)),
        new Option("Custom model…", "custom"),
      );
      if (saved && optionsList.includes(saved)) {
        select.value = saved;
        custom.hidden = true;
      } else {
        select.value = "custom";
        custom.hidden = false;
        custom.value = saved;
      }

      const container = $("wsInstalledModelsList");
      if (!data?.models?.length) {
        container.innerHTML =
          '<span class="recent-empty">No installed local Ollama models discovered</span>';
      } else {
        container.replaceChildren();
        for (const m of data.models) {
          const row = document.createElement("div");
          row.className = "installed-model-row";
          const meta = document.createElement("div");
          meta.className = "installed-model-meta";
          const title = document.createElement("strong");
          title.style.fontSize = "13px";
          title.textContent = m.name;
          const badges = document.createElement("div");
          badges.className = "installed-model-badges";
          const addChip = (txt, cls = "status-chip") => {
            const c = document.createElement("span");
            c.className = cls;
            c.textContent = txt;
            badges.appendChild(c);
          };
          addChip(formatBytesLabel(m.sizeBytes));
          if (m.parameterSize) addChip(m.parameterSize);
          if (m.quantizationLevel) addChip(m.quantizationLevel);
          for (const cap of m.capabilities || []) addChip(cap);
          if (data.lifecycle?.activeModel === m.name) {
            addChip("Loaded", "status-chip ready");
          }
          meta.append(title, badges);
          const useBtn = document.createElement("button");
          useBtn.type = "button";
          useBtn.className = "pill-btn sm";
          useBtn.textContent = saved === m.name ? "Selected" : "Select";
          useBtn.disabled = saved === m.name;
          useBtn.onclick = () => {
            select.value = m.name;
            custom.hidden = true;
            $("wsSaveConfigBtn").click();
          };
          row.append(meta, useBtn);
          container.appendChild(row);
        }
      }
      return;
    }

    if (["studio", "minicpm"].includes(provider)) {
      $("wsLocalStatusText").textContent = "Checking local service…";
      const res = await sky
        .invoke("localModels", provider)
        .catch(() => ({ models: [], error: "Unavailable" }));
      $("wsLocalStatusText").textContent =
        res.error ||
        (res.models.length ? "Local service ready" : "No models found");
      const list = res.models.length ? res.models : saved ? [saved] : [];
      select.replaceChildren(
        ...list.map((id) => new Option(id, id)),
        new Option("Custom model…", "custom"),
      );
      if (saved && list.includes(saved)) {
        select.value = saved;
        custom.hidden = true;
      } else {
        select.value = "custom";
        custom.hidden = false;
        custom.value = saved;
      }
    } else if (currentPrefs.liveModels?.[provider]) {
      select.replaceChildren(
        ...currentPrefs.liveModels[provider].map((id) => new Option(id, id)),
      );
      select.value = saved || currentPrefs.liveModels[provider][0];
      custom.hidden = true;
    } else {
      select.replaceChildren(
        ...(saved ? [new Option(saved, saved)] : []),
        new Option("Custom model…", "custom"),
      );
      select.value = saved || "custom";
      custom.hidden = select.value !== "custom";
      custom.value = saved;
    }
  }

  $("wsLoadModelBtn").onclick = async () => {
    const model =
      $("wsModelSelect").value === "custom"
        ? $("wsCustomModelInput").value.trim()
        : $("wsModelSelect").value;
    if (!model) {
      $("wsLifecycleActionNote").textContent = "Choose a model first.";
      return;
    }
    $("wsLoadModelBtn").disabled = true;
    $("wsLifecycleActionNote").textContent = `Loading ${model}…`;
    try {
      const res = await sky.invoke("aiLoadModel", model);
      $("wsLifecycleActionNote").textContent =
        `Confirmed loaded via /api/ps: ${res.lifecycle.activeModel}`;
      await refreshMemory();
      await syncModelControls();
    } catch (e) {
      $("wsLifecycleActionNote").textContent = e.message.replace(
        /^Error invoking remote method '[^']+': Error: /,
        "",
      );
    } finally {
      $("wsLoadModelBtn").disabled = false;
    }
  };

  $("wsUnloadModelBtn").onclick = async () => {
    $("wsUnloadModelBtn").disabled = true;
    $("wsLifecycleActionNote").textContent = "Unloading active model…";
    try {
      await sky.invoke("aiUnloadModel");
      $("wsLifecycleActionNote").textContent =
        "Confirmed unloaded from Ollama /api/ps.";
      await refreshMemory();
      await syncModelControls();
    } catch (e) {
      $("wsLifecycleActionNote").textContent = e.message.replace(
        /^Error invoking remote method '[^']+': Error: /,
        "",
      );
    } finally {
      $("wsUnloadModelBtn").disabled = false;
    }
  };

  $("wsProvider").onchange = () => syncModelControls();
  $("wsModelSelect").onchange = () => {
    $("wsCustomModelInput").hidden = $("wsModelSelect").value !== "custom";
  };
  $("wsRescanModelsBtn").onclick = () => syncModelControls();

  $("wsPointerMode").onchange = () =>
    sky.invoke("pointerMode", $("wsPointerMode").value).catch(() => {});
  $("wsStartAtLogin").onchange = () =>
    sky.invoke("startAtLogin", $("wsStartAtLogin").checked).catch(() => {});
  $("wsQuitBtn").onclick = () => sky.send("quit");

  $("wsSaveConfigBtn").onclick = async () => {
    const provider = $("wsProvider").value;
    const model =
      $("wsModelSelect").value === "custom"
        ? $("wsCustomModelInput").value.trim()
        : $("wsModelSelect").value;
    $("wsSaveStatus").textContent = "Saving…";
    try {
      currentPrefs = await sky.invoke("save", {
        provider,
        model,
        baseUrl:
          provider === "custom" ? $("wsBaseUrlInput").value.trim() : undefined,
        language: $("wsLanguage").value,
        key: $("wsKeyInput").value.trim(),
        preferences: $("wsPreferences").value,
        slow: $("wsSlow").checked,
        reviewMode: $("wsReviewMode").value,
        shareControls: $("wsShareControls").checked,
        autoListen: $("wsAutoListen").checked,
      });
      $("wsKeyInput").value = "";
      $("wsSaveStatus").textContent = "Saved";
      await refreshSettings();
    } catch (e) {
      $("wsSaveStatus").textContent = e.message.replace(
        /^Error invoking remote method '[^']+': Error: /,
        "",
      );
    }
  };

  function renderPermissions(p) {
    if (!p) return;
    const mapLabel = (state) =>
      state === "ready"
        ? "✓ Ready"
        : state === "settings"
          ? "Open Settings ↗"
          : state === "restricted"
            ? "Restricted"
            : "Allow ↗";
    const apply = (btn, state) => {
      btn.textContent = mapLabel(state);
      btn.disabled = state === "ready" || state === "restricted";
      btn.classList.toggle("primary", state !== "ready");
    };
    apply($("wsPermInputBtn"), p.input);
    apply($("wsPermScreenBtn"), p.screen);
    apply($("wsPermMicBtn"), p.mic);

    $("compAxState").textContent =
      p.input === "ready" ? "Granted" : "Needs Access";
    $("compAxState").className =
      "mono " + (p.input === "ready" ? "text-success" : "text-warning");
    $("compScreenState").textContent =
      p.screen === "ready" ? "Granted" : "Needs Access";
    $("compScreenState").className =
      "mono " + (p.screen === "ready" ? "text-success" : "text-warning");
  }

  async function requestPerm(kind) {
    const p = await sky.invoke("permissions", kind).catch(() => null);
    if (p) renderPermissions(p);
  }
  $("wsPermInputBtn").onclick = () => requestPerm("input");
  $("wsPermScreenBtn").onclick = () => requestPerm("screen");
  $("wsPermMicBtn").onclick = () => requestPerm("mic");
  $("wsRefreshPermsBtn").onclick = () => refreshSettings();

  $("wsCheckWhisperBtn").onclick = async () => {
    $("wsWhisperStatus").textContent = "Checking 127.0.0.1:8178…";
    const problem = await sky.invoke("checkWhisper").catch((e) => e.message);
    if (!problem) {
      $("wsWhisperStatus").textContent =
        "Whisper server ready at 127.0.0.1:8178";
      $("wsWhisperChip").textContent = "Ready";
      $("wsWhisperChip").className = "status-chip ready";
    } else {
      $("wsWhisperStatus").textContent = problem;
      $("wsWhisperChip").textContent = "Offline";
      $("wsWhisperChip").className = "status-chip warning";
    }
  };

  // Receive real-time state updates from main.js
  sky.on("workspace", (event, data) => {
    if (event === "uiState") {
      const { kind, payload } = data;
      if (kind === "busy") {
        lastBusy = !!payload;
        $("chatStopBtn").hidden = !lastBusy && !currentVoice;
        if (lastBusy) {
          setOrbState("executing", "Executing…");
          $("globalStatusText").textContent = "Working · Local";
          $("globalStatusDot").className = "dot primary";
        } else {
          setOrbState(currentVoice ? "listening" : "idle");
          $("globalStatusText").textContent = currentVoice
            ? "Listening · Voice"
            : "VEX Ready · Local";
          $("globalStatusDot").className = "dot";
        }
      } else if (kind === "status" && payload) {
        $("globalStatusText").textContent = payload;
        $("computerStageTag").textContent = payload;
        recordAction("status: " + payload);
        if (!lastBusy && pendingUserPrompt) {
          pendingUserPrompt = null;
        }
        if (!activeStream.agentMode) {
          if (replyTarget === "study") {
            appendSecondaryChat("studyChatFeed", "vex", payload);
          } else if (replyTarget === "developer") {
            appendSecondaryChat("devChatFeed", "vex", payload);
          } else if (
            replyTarget === "conversation" &&
            payload !== "Listening…"
          ) {
            const conv = getActiveConversation();
            const last = conv?.messages[conv.messages.length - 1];
            if (last && last.role === "vex" && lastBusy) {
              last.text = payload;
              renderConversation();
            } else {
              appendChatMessage("vex", payload);
            }
          }
        }
      } else if (kind === "setup") {
        appendChatMessage(
          "vex",
          "Configure a local or API provider in Settings → AI Models before sending AI prompts.",
        );
        switchView("settings");
        switchSettingsTab("models");
      } else if (kind === "reset") {
        lastBusy = false;
        currentVoice = false;
        $("chatStopBtn").hidden = true;
        setOrbState("idle");
        $("globalStatusText").textContent = "VEX Ready · Local";
        $("globalStatusDot").className = "dot";
      }
    } else if (event === "reviewProposal") {
      reviewToken = data?.token || null;
      if (data?.active) {
        $("computerApprovalCard").hidden = false;
        $("computerApprovalTitle").textContent =
          "Approval Required · " + (data.action || "Desktop Action");
        $("computerApprovalDetails").textContent =
          data.details || "Confirm action before VEX executes it.";
        $("globalStatusText").textContent = "Awaiting Approval";
        $("globalStatusDot").className = "dot warning";
        $("globalStatusPill").classList.add("warning");
        $("inspectorState").textContent = "Paused";
        $("inspectorState").className = "inspector-label text-warning";
      } else {
        $("computerApprovalCard").hidden = true;
        $("globalStatusPill").classList.remove("warning");
        $("inspectorState").textContent = lastBusy ? "Running" : "Idle";
        $("inspectorState").className =
          "inspector-label " + (lastBusy ? "text-primary" : "text-success");
      }
    } else if (event === "switchView" && data) {
      switchView(data);
    } else if (event === "voiceState") {
      currentVoice = !!data;
      $("homeVoiceBtn").classList.toggle("listening", currentVoice);
      $("chatVoiceBtn").classList.toggle("listening", currentVoice);
      $("chatStopBtn").hidden =
        !lastBusy && !currentVoice && !activeStream.active;
      setOrbState(currentVoice ? "listening" : "idle");
    } else if (event === "aiStream" && data) {
      if (data.type === "delta" || data.type === "done") {
        const text = data.type === "done" ? data.text : data.fullText;
        if (activeStream.target === "conversation") {
          const conv = getActiveConversation();
          const last = conv?.messages[conv.messages.length - 1];
          if (last && last.role === "vex") {
            last.text =
              text || (data.type === "done" ? "" : "Thinking locally…");
            if (data.type === "done") last.status = "complete";
            renderConversation();
          }
        } else if (activeStream.secondaryBubble) {
          const p = activeStream.secondaryBubble.querySelector(".chat-prose");
          if (p && text) p.textContent = text;
        }
      }
    } else if (event === "aiModelState" && data) {
      renderLifecycleState(data, latestAiStatus?.status);
    } else if (event === "aiMemoryAlert" && data) {
      latestMemory = data;
      renderMemoryMetrics();
    } else if (event === "agentUpdate" && data) {
      renderAgentState(data);
    } else if (event === "settingsSaved") {
      refreshSettings();
    } else if (event === "agentPreviewFrame" && data?.dataUrl) {
      $("computerIdlePreview").hidden = true;
      $("computerCapturedImg").src = data.dataUrl;
      $("computerCapturedImg").hidden = false;
      $("computerStageTag").textContent = `${data.width}×${data.height}`;
    }
  });

  sky
    .invoke("agentStatus")
    .then(renderAgentState)
    .catch(() => {});
  loadPersistedConversations();
  refreshSettings();
})();
