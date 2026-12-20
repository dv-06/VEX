// Bind once. No shell or helper process on the input path.
const ffi = require("koffi");
const { createInputLifecycle } = require("./controls/input-lifecycle");
const input = createInputLifecycle();
const {
  windowsTyping,
  waitForApprovalRelease,
  waitForEnterRelease,
} = require("./input-guard");
const { normalizeShortcut } = require("./commands");
const mac = process.platform === "darwin";
const keys = {
  enter: [36, 13],
  tab: [48, 9],
  space: [49, 32],
  escape: [53, 27],
  backspace: [51, 8],
  delete: [117, 46],
  left: [123, 37],
  right: [124, 39],
  down: [125, 40],
  up: [126, 38],
  home: [115, 36],
  end: [119, 35],
  pageup: [116, 33],
  pagedown: [121, 34],
  primary: [55, 17],
  ctrl: [59, 17],
  shift: [56, 16],
  alt: [58, 18],
  meta: [55, 91],
  "-": [27, 189],
  "=": [24, 187],
  ",": [43, 188],
  ".": [47, 190],
  "/": [44, 191],
  "[": [33, 219],
  "]": [30, 221],
};
[
  0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46, 45, 31, 35, 12, 15, 1, 17, 32,
  9, 13, 7, 16, 6,
].forEach((code, i) => (keys[String.fromCharCode(97 + i)] = [code, 65 + i]));
[29, 18, 19, 20, 21, 23, 22, 26, 28, 25].forEach(
  (code, i) => (keys[i] = [code, 48 + i]),
);

function quartz() {
  const lib = ffi.load(
    "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices",
  );
  const point = ffi.struct("SkyPoint", { x: "double", y: "double" });
  const mouse = lib.func("CGEventCreateMouseEvent", "void *", [
    "void *",
    "int",
    point,
    "int",
  ]);
  const wheel = lib.func(
    "void *CGEventCreateScrollWheelEvent(void *, int, uint32_t, ...)",
  );
  const keyboard = lib.func(
    "void *CGEventCreateKeyboardEvent(void *, uint16_t, bool)",
  );
  const unicode = lib.func(
    "void CGEventKeyboardSetUnicodeString(void *, unsigned long, const void *)",
  );
  const flags = lib.func("void CGEventSetFlags(void *, uint64_t)");
  const field = lib.func(
    "void CGEventSetIntegerValueField(void *, int, int64_t)",
  );
  const post = lib.func("void CGEventPost(int, void *)");
  const release = lib.func("void CFRelease(void *)");
  const idle = lib.func(
    "double CGEventSourceSecondsSinceLastEventType(int, uint32_t)",
  );
  const emit = (e) => {
    if (!e) throw Error("Quartz could not allocate an input event.");
    try {
      post(0, e);
    } finally {
      release(e);
    }
  };
  return {
    typing: () => idle(1, 10) < 0.032,
    move: (p) => emit(mouse(null, 5, p, 0)),
    click(p, button, count) {
      const right = button === "right";
      for (let i = 1; i <= count; i++) {
        const event = (type) => {
          const e = mouse(null, type, p, +right);
          if (!e) throw Error("Quartz could not allocate a mouse event.");
          try {
            field(e, 1, i);
            post(0, e);
          } finally {
            release(e);
          }
        };
        input.run((hold) =>
          hold(
            () => event(right ? 3 : 1),
            () => event(right ? 4 : 2),
          ),
        );
      }
    },
    scroll: (dy) => emit(wheel(null, 0, 1, "int", -dy)),
    key(code, down, mask) {
      const e = keyboard(null, code, down);
      if (!e) throw Error("Quartz could not allocate a keyboard event.");
      try {
        flags(e, mask);
        post(0, e);
      } finally {
        release(e);
      }
    },
    type(value) {
      for (const chunk of value.match(/.{1,12}/gsu) || []) {
        const text = Buffer.from(chunk, "utf16le");
        const event = (down) => {
          const e = keyboard(null, 0, down);
          if (!e) throw Error("Quartz could not allocate a keyboard event.");
          try {
            flags(e, 0);
            unicode(e, chunk.length, text);
            post(0, e);
          } finally {
            release(e);
          }
        };
        input.run((hold) =>
          hold(
            () => event(true),
            () => event(false),
          ),
        );
      }
    },
  };
}
function windows() {
  const lib = ffi.load("user32.dll");
  const move = lib.func("int SetCursorPos(int, int)");
  const send = lib.func("uint32_t SendInput(uint32_t, const void *, int)");
  const active = lib.func("void *GetForegroundWindow()");
  const focus = lib.func("int SetForegroundWindow(void *)");
  const held = lib.func("int16_t GetAsyncKeyState(int)");
  // Page Up through the arrows and Delete share scan codes with the keypad.
  // Without the extended flag, Num Lock makes Windows release Shift around them.
  const extended = new Set([33, 34, 35, 36, 37, 38, 39, 40, 46]);
  function key(code, down, unicode = false) {
    const b = Buffer.alloc(40);
    b.writeUInt32LE(1);
    b.writeUInt16LE(code, unicode ? 10 : 8);
    b.writeUInt32LE(
      (unicode ? 4 : extended.has(code) ? 1 : 0) | (down ? 0 : 2),
      12,
    );
    if (!send(1, b, 40)) throw Error("Windows blocked input to this window.");
  }
  function mouse(flag, data = 0) {
    // INPUT contains a MOUSEINPUT union starting at byte 8 on 64-bit Windows.
    const event = Buffer.alloc(40);
    event.writeInt32LE(data, 16);
    event.writeUInt32LE(flag, 20);
    if (send(1, event, event.length) !== 1)
      throw Error("Windows blocked mouse input.");
  }
  return {
    active,
    focus,
    typing: () => windowsTyping(held),
    enterHeld: () => held(13) < 0,
    waitForApprovalRelease: (options) => waitForApprovalRelease(held, options),
    waitForEnterRelease: (options) => waitForEnterRelease(held, options),
    move: (p) => {
      if (!move(p.x, p.y)) throw Error("Windows could not move the pointer.");
    },
    click(p, button, count) {
      const flag = button === "right" ? 8 : 2;
      for (let i = 0; i < count; i++) {
        input.run((hold) =>
          hold(
            () => mouse(flag),
            () => mouse(flag * 2),
          ),
        );
      }
    },
    scroll: (dy) => mouse(2048, -Math.trunc(dy)),
    key: (code, down) => key(code, down),
    type(value) {
      for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        input.run((hold) =>
          hold(
            () => key(code, true, true),
            () => key(code, false, true),
          ),
        );
      }
    },
  };
}
const driver = mac ? quartz() : windows();
driver.press = (value) => {
  const chord = normalizeShortcut(value).split("+");
  const modifiers = {
    primary: 1 << 20,
    meta: 1 << 20,
    shift: 1 << 17,
    ctrl: 1 << 18,
    alt: 1 << 19,
  };
  if (
    chord.length > 5 ||
    chord.some(
      (k, i) =>
        !Object.hasOwn(keys, k) ||
        (i < chord.length - 1 && !Object.hasOwn(modifiers, k)),
    )
  )
    throw Error("Unsupported shortcut");
  let mask = 0;
  input.run((hold) => {
    for (const k of chord) {
      const code = keys[k][mac ? 0 : 1];
      const modifier = modifiers[k] || 0;
      mask |= modifier;
      hold(
        () => driver.key(code, true, mask),
        () => {
          mask &= ~modifier;
          driver.key(code, false, mask);
        },
      );
    }
  });
};
driver.releaseInput = input.release;
module.exports = driver;
