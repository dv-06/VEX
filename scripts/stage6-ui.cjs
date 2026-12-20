// Synthetic renderer evidence only. Never uses the normal application profile.
const { app, BrowserWindow } = require("electron");
const { mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { setTimeout: delay } = require("node:timers/promises");
const assert = require("node:assert/strict");

const data =
  process.env.VEX_UI_FIXTURE_PROFILE ||
  mkdtempSync(join(tmpdir(), "vex-stage6-ui-"));
const before = process.env.VEX_UI_BASELINE === "1";
app.setPath("userData", data);
const preferences = join(data, "preferences.json");
const restart = process.env.VEX_UI_RESTART === "1";
if (!restart)
  writeFileSync(
    preferences,
    JSON.stringify({ language: "auto", provider: "ollama", onboarded: true }),
  );
// Leave any real homes, services and credentials untouched.
require(
  process.env.VEX_UI_APP_ASAR
    ? join(process.env.VEX_UI_APP_ASAR, "app/main.js")
    : "../app/main",
);

function renderer(window, expression) {
  return window.webContents.executeJavaScript(expression);
}

async function waitFor(fn) {
  for (let i = 0; i < 150; i++) {
    try {
      const result = await fn();
      if (result) return result;
    } catch {}
    await delay(40);
  }
  throw Error("The Quick Bar or workspace did not reach the expected state.");
}

async function inspect() {
  await app.whenReady();
  const windowFor = (file) =>
    BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().endsWith(file),
    );
  const bar = await waitFor(() => windowFor("bar.html"));
  const workspace = await waitFor(() => windowFor("workspace.html"));
  await waitFor(() => renderer(bar, "typeof prefs !== 'undefined' && prefs"));
  await waitFor(() =>
    renderer(
      workspace,
      'document.readyState === "complete" && document.querySelector("#wsLanguage").options.length',
    ),
  );
  bar.show();
  workspace.showInactive();
  const read = () =>
    renderer(
      bar,
      '({ title: document.title, placeholder: input.placeholder, status: $("answer").textContent, lang: input.lang, settingsName: $("title").textContent })',
    );
  const startup = await read();
  const settingsInWorkspace = await renderer(
    workspace,
    '({ title:document.title, current:document.querySelector("#wsLanguage").value })',
  );
  const say = (kind, payload) => bar.webContents.send("ui", kind, payload);
  const save = (lang) =>
    renderer(
      workspace,
      'sky.invoke("save", {provider:"ollama",model:"qwen3-vl:2b-instruct",language:' +
        JSON.stringify(lang) +
        ',preferences:""})',
    );
  await save("ar");
  await waitFor(async () => (await read()).lang === "ar");
  say("status", { kind: "notice", text: "Done" });
  await waitFor(async () => (await read()).status === "تم");
  const selectedArabic = await read();
  const settings = await save("en");
  await waitFor(async () => (await read()).lang === "en");
  await renderer(
    bar,
    'voice=true; status({kind:"content",text:"Hello مرحبًا 123"}); refresh()',
  );
  say("voiceSession", { session: 41 });
  say("voiceSession", { session: 42 });
  say("partial", { text: "قديم", revision: settings.revision, session: 41 });
  await delay(60);
  const delayedOldSpeech = await read();
  say("partial", { text: "حديث", revision: settings.revision, session: 42 });
  await waitFor(async () => (await read()).placeholder === "حديث");
  const mixedContent = await read();
  say("settingsSaved", {
    ...settings,
    language: "ar",
    revision: settings.revision - 1,
  });
  await delay(40);
  const afterStaleSettings = await read();
  await renderer(bar, "reset()");
  await renderer(workspace, 'window.sky.invoke("settings")');
  const persisted = JSON.parse(readFileSync(preferences, "utf8")).language;
  if (!before) {
    assert.equal(app.name, "VEX");
    assert.equal(startup.placeholder, "Ask VEX…");
    assert.equal(settingsInWorkspace.current, restart ? "en" : "auto");
    assert.doesNotMatch(startup.settingsName, /opensky/i);
    assert.equal(delayedOldSpeech.placeholder, "Ask VEX…");
    assert.equal(mixedContent.status, "Hello مرحبًا 123");
    assert.equal(afterStaleSettings.lang, "en");
    assert.equal(persisted, "en");
  }
  console.log(
    JSON.stringify({
      app: app.name,
      startup,
      settingsInWorkspace,
      selectedArabic,
      delayedOldSpeech,
      mixedContent,
      afterStaleSettings,
      persisted,
      barVisible: bar.isVisible(),
      workspaceVisible: workspace.isVisible(),
    }),
  );
}
inspect().then(
  () => app.quit(),
  (err) => {
    console.error(err);
    app.exit(1);
  },
);
