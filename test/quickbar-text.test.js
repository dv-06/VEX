const test = require("node:test");
const assert = require("node:assert/strict");
const { languageInstructions, languageCatalog } = require("../app/languages");
const { buildSystemPrompt } = require("../app/ai/coordinator");

test("languageInstructions defaults auto mode cleanly to English while preserving explicit multilingual requests", () => {
  const autoPrompt = languageInstructions("auto");
  assert.match(autoPrompt, /Reply in the language of the latest/i);
  assert.match(autoPrompt, /Default to English/i);

  const frenchPrompt = languageInstructions("fr");
  assert.match(frenchPrompt, /French/);

  const arabicPrompt = languageInstructions("ar");
  assert.match(arabicPrompt, /Arabic/);
});

test("buildSystemPrompt includes languageInstructions cleanly", () => {
  const sys = buildSystemPrompt({ mode: "home", language: "auto" });
  assert.match(sys, /Default to English/);

  const list = languageCatalog();
  const ar = list.find((l) => l.id === "ar");
  assert.equal(ar.label, "Arabic");
  assert.ok(ar.native);
});
