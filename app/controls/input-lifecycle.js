// Register a release before attempting a down event. A failed call can
// still have posted input. Retain failed releases for Stop or shutdown.
function createInputLifecycle() {
  const held = [];
  function release() {
    let failure;
    for (const up of [...held].reverse()) {
      try {
        up();
        held.splice(held.lastIndexOf(up), 1);
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure) throw failure;
  }
  function run(sequence) {
    release();
    let failure;
    try {
      sequence((down, up) => {
        held.push(up);
        down();
      });
    } catch (error) {
      failure = error;
    }
    try {
      release();
    } catch (error) {
      failure ??= error;
    }
    if (failure) throw failure;
  }
  return { run, release };
}
module.exports = { createInputLifecycle };
