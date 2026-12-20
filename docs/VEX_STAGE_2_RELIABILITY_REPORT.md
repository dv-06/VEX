# VEX Stage 2 browser reliability

19 December 2026 · macOS · local fixtures · branch `vex`

## Behavior

The original form accepted Paper but stayed on the original page after Enter. Clicking Find separately produced Stock Paper 23. The dropdown stayed Red. The revised fixture verifies one Enter attempt, the /results path and Stock Paper 23. A separate controller task verifies Blue and its underlying value b after one change.

- `app/agent/browser-cdp.js` checks the focused field and retained text, guards search submission, and verifies navigation against the destination and requested content. It reuses snapshot and DOM identity checks for single-select HTML controls and checks the selected index and value after changes.
- `app/agent/action-schema.js`, `app/agent/executor.js` and `app/agent/capabilities.js` route a bounded select_option action using the current observation.
- `app/agent/agent.js` and `app/agent/planner.js` track submission attempts, check the requested route and verify selection from fresh evidence. An ignored Enter blocks without an automatic second submission.
- `test/browser-perception.test.js` exercises layout movement, changed option values, duplicate and disabled options, page reversions, unsafe default submission, ignored Enter, redirects and missing text.

## Verification

Run from opensky. The original harness and Stage 1 results remain unchanged.

- `node scripts/stage1.cjs 30` passed all 870 trials across 29 scenarios. Browser fixtures recorded 90 expected dispatches and 540 expected blocks. Controller fixtures recorded 30 completed, 90 partial, 90 blocked and 30 stopped as expected. [Trial records](../test-results/vex-stage-2.json) include every row.
- `VEX_STAGE2_ROUNDS=5 node --test --test-name-pattern='Stage 2' test/browser-perception.test.js` passed all five rounds.
- The first concurrent `npm run check` blocked a moving shadow target before clicking. The cause remains uncertain. The hover guard stayed enabled. `npm test` and two subsequent isolated `npm run check` runs each passed 498 with three skips covering Windows and PyGObject/GStreamer.
- `npm run smoke` and `npm run pack -- --config.directories.output=$D/final-build` passed with D set to a separate temporary directory. The macOS build was unsigned.

## Limits

Selection uses isolated DOM updates and synthetic input and change events. Sites requiring trusted events, custom widgets and multiple selection are outside this verification. Strict URL checks can reject legitimate redirects. Live sites, Windows and unattended use remain unverified.
