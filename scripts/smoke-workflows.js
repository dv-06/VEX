const assert = require("node:assert/strict");
const { ipcMain, screen, systemPreferences } = require("electron");
const { Guard } = require("../app/controls/guard");

// Exercise the controller-owned read-only workflow route and prove that
// unsupported plans cannot reach the desktop executor.
module.exports = async function testReplay({ bar, driver, send, check }) {
  const original = {
    scroll: driver.scroll,
    move: driver.move,
    focus: driver.focus,
    isFocused: bar.isFocused,
    map: Guard.prototype.map,
    send: bar.webContents.send,
    cursor: screen.getCursorScreenPoint,
    trusted: systemPreferences.isTrustedAccessibilityClient,
  };
  const scrolls = [];
  let frame = 0;
  try {
    driver.scroll = (dy) => scrolls.push(dy);
    driver.move = () => assert.fail("unexpected pointer movement");
    Guard.prototype.map = async () => [];
    if (process.platform === "darwin")
      systemPreferences.isTrustedAccessibilityClient = () => true;
    // Move during the first scroll's result check. Starting a new action
    // batch for the next scroll would accept the new position as its origin.
    screen.getCursorScreenPoint = () => ({ x: frame >= 2 ? 180 : 100, y: 100 });
    bar.webContents.send = function (channel, event, data) {
      if (channel !== "ui" || event !== "media")
        return original.send.apply(this, arguments);
      assert.equal(data.kind, "frame");
      ipcMain.emit("result", {}, data.id, "synthetic frame " + ++frame);
    };
    driver.focus = () => {};
    await send('save workflow visual ["wait"]');
    await check('$("answer").textContent==="Saved visual"');
    await send("run workflow visual");
    await check(
      '$("answer").textContent==="Read-only workflow observations verified."',
    );
    await send("delete workflow visual");
    await check('$("answer").textContent==="Deleted visual"');
    bar.isFocused = () => true;
    await send('save workflow label ["label Ready"]');
    await check('$("answer").textContent==="Saved label"');
    await send("run workflow label");
    await check(
      '$("answer").textContent==="Blocked: Quick Bar workflows support only wait, wait for, and expect."',
    );
    assert.equal(frame, 0);
    assert.deepEqual(scrolls, []);
    await send("delete workflow label");
    await check('$("answer").textContent==="Deleted label"');
    await send('save workflow mixed ["label Ready","scroll down"]');
    await check('$("answer").textContent==="Saved mixed"');
    await send("run workflow mixed");
    await check(
      '$("answer").textContent==="Blocked: Quick Bar workflows support only wait, wait for, and expect."',
    );
    assert.equal(frame, 0);
    assert.deepEqual(scrolls, []);
    bar.isFocused = original.isFocused;
    await send("delete workflow mixed");
    await check('$("answer").textContent==="Deleted mixed"');
    console.log("Read-only workflow route blocks label and input actions");
    await send('save workflow twice ["scroll down","scroll down"]');
    await check('$("answer").textContent==="Saved twice"');
    await send("run workflow twice");
    await check(
      '$("answer").textContent==="Blocked: Quick Bar workflows support only wait, wait for, and expect."',
    );
    assert.deepEqual(scrolls, []);
    assert.equal(frame, 0);
  } finally {
    driver.scroll = original.scroll;
    driver.move = original.move;
    driver.focus = original.focus;
    bar.isFocused = original.isFocused;
    Guard.prototype.map = original.map;
    screen.getCursorScreenPoint = original.cursor;
    bar.webContents.send = original.send;
    if (process.platform === "darwin")
      systemPreferences.isTrustedAccessibilityClient = original.trusted;
  }
};
