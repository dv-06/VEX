const { contextBridge, ipcRenderer: ipc } = require("electron");
contextBridge.exposeInMainWorld("sky", {
  on: (name, fn) => {
    if (["ui", "mark", "clear", "workspace"].includes(name))
      ipc.on(name, (_, ...args) => fn(...args));
  },
  send: (name, ...args) => {
    if (
      [
        "resize",
        "stop",
        "hide",
        "quit",
        "result",
        "audio",
        "command",
        "warm",
        "openWorkspace",
        "toggleBar",
        "toggleBarVoice",
        "reviewDecision",
      ].includes(name)
    )
      ipc.send(name, ...args);
  },
  invoke: (name, ...args) => {
    if (
      [
        "voice",
        "save",
        "settings",
        "checkUpdates",
        "automaticUpdates",
        "startAtLogin",
        "pointerMode",
        "account",
        "routerModels",
        "gatewayModels",
        "localModels",
        "localSetup",
        "localGuide",
        "checkWhisper",
        "permissions",
        "testScreen",
        "getKey",
        "memoryMetrics",
        "storageInfo",
        "capturePreview",
        "selectDocument",
        "selectProjectFolder",
        "selectCodeFile",
        "aiStatus",
        "aiRefreshModels",
        "aiLoadModel",
        "aiUnloadModel",
        "aiChatSend",
        "aiChatCancel",
        "aiListConversations",
        "aiCreateConversation",
        "aiGetConversation",
        "aiDeleteConversation",
        "aiListMemories",
        "aiSaveMemory",
        "aiDeleteMemory",
        "decisionModels",
        "agentClassify",
        "agentRunTask",
        "agentPause",
        "agentResume",
        "agentStop",
        "agentApprove",
        "agentStatus",
      ].includes(name)
    )
      return ipc.invoke(name, ...args);
  },
});
