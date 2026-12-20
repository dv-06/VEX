function displayIdentity(display) {
  const { id, bounds, scaleFactor, rotation } = display;
  return JSON.stringify([
    id,
    bounds.x,
    bounds.y,
    bounds.width,
    bounds.height,
    scaleFactor,
    rotation,
  ]);
}

function sameFocus(expected, current, requireControl = false) {
  if (
    !expected ||
    !current ||
    expected.processId !== current.processId ||
    expected.window !== current.window
  )
    return false;
  if (
    requireControl &&
    (!expected.control ||
      expected.control !== current.control ||
      expected.editable !== current.editable)
  )
    return false;
  return ["x", "y", "width", "height"].every(
    (key) =>
      Number.isFinite(expected.bounds?.[key]) &&
      expected.bounds[key] === current.bounds?.[key],
  );
}

function focusGuard({
  expected,
  read,
  display,
  getDisplay,
  requireControl,
  signal,
}) {
  return async () => {
    signal?.throwIfAborted();
    const current = await read(signal);
    signal?.throwIfAborted();
    if (
      display !== getDisplay() ||
      !sameFocus(expected, current, requireControl)
    )
      throw Error(
        "Blocked: native application, window, control or display changed.",
      );
  };
}

function displaySource(sources, display, current) {
  if (displayIdentity(display) !== displayIdentity(current)) return null;
  const matching = sources.filter((s) => s.display_id === String(display.id));
  return matching.length === 1 ? matching[0] : null;
}

module.exports = { displayIdentity, displaySource, focusGuard, sameFocus };
