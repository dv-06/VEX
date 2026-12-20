const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  BrowserCDPBackend,
  assertIsolatedProfileDir,
  assertLoopbackHttpUrl,
  assertLoopbackWsUrl,
} = require("../app/agent/browser-cdp");

function createFakeCdpHarness({
  url = "https://example.org/movies",
  title = "Movies Search",
  visibleText = "Search for Movies Avengers: Doomsday Coming Dec 18",
  axNodes = [],
  domInspectMap = {},
  domFallbackList = [],
  tabs = [
    {
      id: "tab-1",
      type: "page",
      title: "Movies Search",
      url: "https://example.org/movies",
      webSocketDebuggerUrl: "ws://127.0.0.1:49152/devtools/page/tab-1",
    },
    {
      id: "tab-2",
      type: "page",
      title: "Docs",
      url: "https://docs.python.org",
      webSocketDebuggerUrl: "ws://127.0.0.1:49152/devtools/page/tab-2",
    },
  ],
} = {}) {
  const sentMethods = [];
  let childExited = false;
  let lastResolveSeq = 0;
  const resolveObjMap = {};

  class FakeWs extends EventEmitter {
    constructor(wsUrl) {
      super();
      this.url = wsUrl;
      this.readyState = 0;
      setTimeout(() => {
        this.readyState = 1;
        this.emit("open");
      }, 5);
    }
    send(raw) {
      const msg = JSON.parse(raw);
      sentMethods.push(msg.method);
      let result = {};
      if (msg.method === "Accessibility.getFullAXTree") {
        result = { nodes: axNodes };
      } else if (msg.method === "Runtime.evaluate") {
        const expr = String(msg.params?.expression || "");
        if (expr.includes("document.querySelectorAll")) {
          if (expr.includes("a[href], button, input")) {
            result = { result: { value: domFallbackList } };
          } else {
            result = {
              result: {
                value: {
                  url,
                  title,
                  readyState: "complete",
                  visibleText,
                  headings: [title],
                  scrollY: 0,
                  viewportWidth: 1360,
                  viewportHeight: 880,
                },
              },
            };
          }
        }
      } else if (msg.method === "DOM.resolveNode") {
        const objId = `obj-${++lastResolveSeq}`;
        resolveObjMap[objId] = msg.params.backendNodeId;
        result = { object: { objectId: objId } };
      } else if (msg.method === "Runtime.callFunctionOn") {
        const backendId = resolveObjMap[msg.params?.objectId];
        result = { result: { value: domInspectMap[backendId] || null } };
      }
      queueMicrotask(() => {
        this.emit("message", JSON.stringify({ id: msg.id, result }));
      });
    }
    close() {
      this.readyState = 3;
      this.emit("close");
    }
  }

  class FakeChild extends EventEmitter {
    constructor() {
      super();
      this.pid = 43210;
      this.exitCode = null;
      this.killed = false;
    }
    kill() {
      if (!childExited) {
        childExited = true;
        this.killed = true;
        this.exitCode = 0;
        this.emit("exit", 0);
      }
    }
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vex-cdp-test-"));
  const fakeBin = path.join(tmpDir, "FakeBrave");
  fs.writeFileSync(fakeBin, "");

  const fetchImpl = async (reqUrl) => {
    const u = new URL(reqUrl);
    if (u.pathname === "/json/version") {
      return {
        ok: true,
        json: async () => ({
          Browser: "Brave Chrome/159.0.0.0",
          webSocketDebuggerUrl: "ws://127.0.0.1:49152/devtools/browser/1",
        }),
      };
    }
    if (u.pathname === "/json/list") {
      return { ok: true, json: async () => tabs };
    }
    return { ok: true, json: async () => ({}) };
  };

  return {
    tmpDir,
    fakeBin,
    sentMethods,
    fetchImpl,
    FakeWs,
    spawnFn: () => new FakeChild(),
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

test("BrowserCDPBackend blocks personal browser profiles and non-loopback CDP endpoints", () => {
  const personalBrave = path.join(
    os.homedir(),
    "Library/Application Support/BraveSoftware/Brave-Browser",
  );
  assert.throws(
    () => assertIsolatedProfileDir(personalBrave),
    /Blocked access to personal browser profile/,
  );
  assert.throws(
    () => assertLoopbackHttpUrl("http://192.168.1.25:9222/json/list"),
    /Remote CDP host blocked/,
  );
  assert.throws(
    () => assertLoopbackWsUrl("wss://evil.example/devtools/page/1"),
    /Unsafe CDP WebSocket protocol blocked/,
  );
});

test("BrowserCDPBackend connects, lists tabs, inspects AX+DOM, filters hidden/disabled, and closes cleanly", async () => {
  const h = createFakeCdpHarness({
    axNodes: [
      {
        nodeId: "n1",
        backendDOMNodeId: 101,
        role: { value: "searchbox" },
        name: { value: "Search for Movies, Events, Plays" },
      },
      {
        nodeId: "n2",
        backendDOMNodeId: 102,
        role: { value: "button" },
        name: { value: "Book Tickets" },
        properties: [{ name: "disabled", value: { value: true } }],
      },
      {
        nodeId: "n3",
        backendDOMNodeId: 103,
        role: { value: "link" },
        name: { value: "Avengers: Doomsday" },
      },
      {
        nodeId: "n4",
        backendDOMNodeId: 104,
        role: { value: "button" },
        name: { value: "Hidden Promo" },
      },
      {
        nodeId: "n5",
        backendDOMNodeId: 105,
        role: { value: "textbox" },
        name: { value: "Enter OTP" },
      },
      {
        nodeId: "n6",
        backendDOMNodeId: 106,
        role: { value: "button" },
        name: { value: "Pay Now" },
      },
    ],
    domInspectMap: {
      101: {
        tag: "input",
        inputType: "search",
        text: "",
        label: "Search for Movies, Events, Plays",
        placeholder: "Search for Movies, Events, Plays",
        value: "",
        disabled: false,
        visible: true,
        rect: { x: 200, y: 120, width: 420, height: 38 },
      },
      102: {
        tag: "button",
        text: "Book Tickets",
        disabled: true,
        visible: true,
        rect: { x: 100, y: 300, width: 120, height: 36 },
      },
      103: {
        tag: "a",
        text: "Avengers: Doomsday",
        href: "https://example.org/movies/avengers-doomsday",
        disabled: false,
        visible: true,
        rect: { x: 80, y: 400, width: 180, height: 240 },
      },
      104: {
        tag: "button",
        text: "Hidden Promo",
        disabled: false,
        visible: false,
        rect: { x: 0, y: 0, width: 0, height: 0 },
      },
      105: {
        tag: "input",
        inputType: "text",
        placeholder: "Enter OTP",
        value: "123456",
        disabled: false,
        visible: true,
        rect: { x: 300, y: 500, width: 180, height: 36 },
      },
      106: {
        tag: "button",
        text: "Pay Now",
        disabled: false,
        visible: true,
        rect: { x: 300, y: 560, width: 180, height: 42 },
      },
    },
  });

  const cdp = new BrowserCDPBackend({
    profileDir: path.join(h.tmpDir, "vex-profile"),
    browserBinaryPath: h.fakeBin,
    fetchImpl: h.fetchImpl,
    WebSocketImpl: h.FakeWs,
    spawnFn: h.spawnFn,
    allocatePort: async () => 49152,
  });

  try {
    const started = await cdp.ensureStarted();
    assert.equal(started.port, 49152);
    assert.equal(started.pid, 43210);
    assert.equal(cdp.isConnected(), true);

    const tabs = await cdp.listTabs();
    assert.equal(tabs.length, 2);
    assert.equal(tabs[1].url, "https://docs.python.org");

    const snap = await cdp.observePage();
    assert.equal(snap.url, "https://example.org/movies");
    assert.equal(snap.elements.length, 6);

    // Default findElements hides disabled & hidden controls
    const activeButtons = cdp.findElements({ query: "Book Tickets" });
    assert.equal(activeButtons.length, 0);
    assert.equal(
      cdp.findElements({ query: "Book Tickets", includeDisabled: true }).length,
      1,
    );
    assert.equal(cdp.findElements({ query: "Hidden Promo" }).length, 0);
    assert.equal(
      cdp.findElements({ query: "Hidden Promo", includeHidden: true }).length,
      1,
    );

    // Semantic match picks exact movie link and search input
    const searchHits = cdp.findElements({ query: "Search", role: "textbox" });
    assert.equal(searchHits.length, 1);
    assert.equal(searchHits[0].ref, "e1");

    const movieHits = cdp.findElements({ query: "Avengers: Doomsday" });
    assert.equal(movieHits.length, 1);
    assert.equal(movieHits[0].role, "link");

    // Sensitive OTP input value is redacted & Pay Now is flagged blockedAction
    const otpEl = snap.elements.find((e) => e.name === "Enter OTP");
    assert.equal(otpEl.sensitiveField, true);
    assert.equal(otpEl.value, "[REDACTED]");
    const payEl = snap.elements.find((e) => e.name === "Pay Now");
    assert.equal(payEl.blockedAction, true);

    // Tab switching
    await cdp.selectTab("tab-2");
    assert.equal(cdp.activeTargetId, "tab-2");
    assert.equal(cdp.lastSnapshot, null);
    await assert.rejects(
      cdp.clickElement({ ref: searchHits[0].ref }),
      /not found|stale/,
    );
    assert.ok(cdp.lastSnapshot);
    cdp.childProcess.kill();
    assert.equal(cdp.lastSnapshot, null);
    assert.equal(cdp.isConnected(), false);
  } finally {
    await cdp.close();
    assert.equal(cdp.isConnected(), false);
    assert.equal(cdp.getOwnedPid(), null);
    h.cleanup();
  }
});

test("BrowserCDPBackend falls back to DOM interactive inspection when AX tree is empty", async () => {
  const h = createFakeCdpHarness({
    axNodes: [],
    domFallbackList: [
      {
        role: "button",
        tag: "button",
        name: "Dec 18",
        text: "Dec 18",
        disabled: false,
        visible: true,
        rect: { x: 400, y: 260, width: 88, height: 40 },
      },
    ],
  });
  const cdp = new BrowserCDPBackend({
    profileDir: path.join(h.tmpDir, "vex-profile"),
    browserBinaryPath: h.fakeBin,
    fetchImpl: h.fetchImpl,
    WebSocketImpl: h.FakeWs,
    spawnFn: h.spawnFn,
    allocatePort: async () => 49152,
  });
  try {
    const snap = await cdp.observePage();
    assert.equal(snap.elements.length, 1);
    assert.equal(snap.elements[0].name, "Dec 18");
    assert.equal(snap.elements[0].role, "button");
  } finally {
    await cdp.close();
    h.cleanup();
  }
});

test("BrowserCDPBackend performs navigation, text entry, verified clicks, dynamic waits, and blocks unsafe/disabled targets", async () => {
  const h = createFakeCdpHarness({
    url: "https://shop.example/",
    title: "Shop Home",
    visibleText: "Welcome Search Products",
    domFallbackList: [
      {
        name: "Search Products",
        role: "searchbox",
        tag: "input",
        domRefKey: "v1_1",
        visible: true,
        rect: { x: 180, y: 80, width: 320, height: 36 },
      },
    ],
    axNodes: [
      {
        nodeId: "n1",
        backendDOMNodeId: 201,
        role: { value: "searchbox" },
        name: { value: "Search Products" },
      },
      {
        nodeId: "n2",
        backendDOMNodeId: 202,
        role: { value: "button" },
        name: { value: "Sold Out" },
        properties: [{ name: "disabled", value: { value: true } }],
      },
      {
        nodeId: "n3",
        backendDOMNodeId: 203,
        role: { value: "button" },
        name: { value: "Checkout" },
      },
      {
        nodeId: "n4",
        backendDOMNodeId: 204,
        role: { value: "textbox" },
        name: { value: "Card Number" },
      },
    ],
    domInspectMap: {
      201: {
        tag: "input",
        inputType: "search",
        label: "Search Products",
        value: "",
        disabled: false,
        visible: true,
        rect: { x: 180, y: 80, width: 320, height: 36 },
      },
      202: {
        tag: "button",
        text: "Sold Out",
        disabled: true,
        visible: true,
        rect: { x: 200, y: 200, width: 120, height: 36 },
      },
      203: {
        tag: "button",
        text: "Checkout",
        disabled: false,
        visible: true,
        rect: { x: 200, y: 260, width: 120, height: 36 },
      },
      204: {
        tag: "input",
        inputType: "text",
        label: "Card Number",
        value: "",
        disabled: false,
        visible: true,
        rect: { x: 200, y: 320, width: 220, height: 36 },
      },
    },
  });

  // Intercept WS sends to simulate live DOM updates on navigate/insertText/click
  let stateUrl = "https://shop.example/";
  let stateTitle = "Shop Home";
  let stateText = "Welcome Search Products";
  let searchValue = "";
  let dynamicReadyAt = 0;

  class StatefulWs extends h.FakeWs {
    send(raw) {
      const msg = JSON.parse(raw);
      h.sentMethods.push(msg.method);
      if (msg.method === "Page.navigate") {
        stateUrl = msg.params.url;
        stateTitle = "Catalog Page";
        stateText = "Catalog Results Widget X";
        dynamicReadyAt = Date.now() + 280;
      } else if (msg.method === "Input.insertText") {
        searchValue = msg.params.text;
        stateText = `Results for ${searchValue} Dec 18`;
        this.emit("__typed", searchValue);
      } else if (msg.method === "Runtime.evaluate") {
        const expr = String(msg.params?.expression || "");
        if (expr.includes("function (domRefKey)")) {
          queueMicrotask(() =>
            this.emit(
              "message",
              JSON.stringify({
                id: msg.id,
                result: {
                  result: {
                    value: {
                      visible: true,
                      focused: true,
                      hitPoint: { x: 340, y: 98 },
                      value: searchValue,
                    },
                  },
                },
              }),
            ),
          );
          return;
        }
        if (!expr.includes("a[href], button, input")) {
          const dynText =
            dynamicReadyAt && Date.now() >= dynamicReadyAt
              ? " Dec 18 Showtimes 7:30 PM"
              : "";
          queueMicrotask(() => {
            this.emit(
              "message",
              JSON.stringify({
                id: msg.id,
                result: {
                  result: {
                    value: {
                      url: stateUrl,
                      title: stateTitle,
                      readyState: "complete",
                      visibleText: stateText + dynText,
                      headings: [stateTitle],
                      scrollY: 0,
                      viewportWidth: 1360,
                      viewportHeight: 880,
                    },
                  },
                },
              }),
            );
          });
          return;
        }
      } else if (msg.method === "Runtime.callFunctionOn") {
        // Return updated search input value on re-inspect
        const origSend = super.send.bind(this);
        if (searchValue) {
          queueMicrotask(() => {
            this.emit(
              "message",
              JSON.stringify({
                id: msg.id,
                result: {
                  result: {
                    value: {
                      tag: "input",
                      inputType: "search",
                      label: "Search Products",
                      value: searchValue,
                      disabled: false,
                      visible: true,
                      rect: { x: 180, y: 80, width: 320, height: 36 },
                    },
                  },
                },
              }),
            );
          });
          return;
        }
        origSend(raw);
        return;
      }
      super.send(raw);
    }
  }

  const cdp = new BrowserCDPBackend({
    profileDir: path.join(h.tmpDir, "vex-profile"),
    browserBinaryPath: h.fakeBin,
    fetchImpl: h.fetchImpl,
    WebSocketImpl: StatefulWs,
    spawnFn: h.spawnFn,
    allocatePort: async () => 49152,
  });

  try {
    const nav = await cdp.navigate("https://shop.example/catalog");
    assert.equal(nav.url, "https://shop.example/catalog");
    assert.equal(nav.title, "Catalog Page");

    const waitHit = await cdp.waitForState({
      text: "Showtimes",
      timeoutMs: 2000,
    });
    assert.equal(waitHit.matched, true);

    const typed = await cdp.enterText({
      query: "Search Products",
      text: "Mechanical Keyboard",
      submit: true,
    });
    assert.equal(typed.entered, "Mechanical Keyboard");
    assert.equal(typed.valueVerified, true);
    assert.ok(typed.snapshot.visibleText.includes("Mechanical Keyboard"));

    // Verify safety blocks
    await assert.rejects(
      cdp.clickElement({ query: "Sold Out" }),
      /disabled and cannot be clicked/,
    );
    await assert.rejects(
      cdp.clickElement({ query: "Checkout" }),
      /Blocked unsafe booking\/payment element/,
    );
    await assert.rejects(
      cdp.enterText({ query: "Card Number", text: "4111" }),
      /Blocked typing into sensitive field/,
    );
  } finally {
    await cdp.close();
    h.cleanup();
  }
});
