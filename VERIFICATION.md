# Verification report

Date: 2026-12-16 · Node 22.23.5 · Chromium 158 (headless, Playwright 1.63.0) · Linux container, 4 vCPU, software rendering.

## Commands run and results

| Command | Result |
|---|---|
| `npm run typecheck` | clean |
| `npm run lint` | clean |
| `npm test` | **438 passed**, 14 files (no network) |
| `npm run build` | succeeds |
| `npm run test:e2e` | **44 passed**, 0 skipped, 0 fixme (Chromium only, ~2.8 min) |
| `npm run probe:crop` | passes; part of the e2e run |
| `npm run probe:live` | **not run**: no provider credentials were available |

## What each layer of evidence covers

### Browser results (real UI, production build, fixture provider)
- Brief §18.2 **B01–B20** and §18.3 **C01–C10** each have a test named by ID in `tests/e2e/`.
  B01–B03 and B12 also run at 1280×720 and 900×700.
- The full §2 / §16 walkthrough (scenes A→E) runs in `tests/e2e/demo.spec.ts`, including undo, redo
  with zero provider calls, reload, re-asking about a generated equation, and JSON export → import
  into a fresh board with positions, grouping and bindings intact.
- Crop fidelity: `docs/screenshots/crop-model.png` (what the model receives) against
  `crop-live.png` (the same region on screen). Same fonts, math, ink and bound arrow; no grid,
  selection, cursors or panels in the crop.
- Screenshots in `docs/screenshots/`: the worked example (`01`–`05`), a dense board (`06`), a
  failure state (`07`) and the finished board at 80 %, 100 % and 150 % zoom.

### Fixture results
The Demo provider is deterministic and cannot see pixels. It proves the interaction, validation,
placement, undo and persistence paths. **It proves nothing about whether a model understands a
drawing.** Its scene-C answer does recompute from the values currently on the board.

### Unit results
Camera maths, hit testing, ink simplification and loop detection, bindings, history and
attribution, schema parsing, IndexedDB and the saver, focus resolution, scene/request building,
proposal validation, layout (including a 160-seed no-overlap property test), the run lifecycle
(cancel, late reply, stale focus, error codes), the bridge routes, and the live adapter's contract
with an injected SDK (image blocks sent as images, tools disabled, environment allowlisted, fail
closed on unexpected tools, no raw provider text in errors).

### Actual provider runs
**None.** The session that built this had no credentials designated for the app, and did not use
its own Claude login for it. An offline dry run of the pinned SDK (fake key, closed port) confirmed
only that the subprocess accepts the streamed image message, reports `tools: ["StructuredOutput"]`
in its init metadata, and turns an abort into `CANCELLED`.

## Unverified live behaviour

Everything below needs `npm run probe:live` and the ten tasks in brief §19 with real credentials.

- A successful structured reply from a real model through the locked-down SDK configuration.
- Whether the model actually uses the image: the paired test with the loop around the left or the
  right of two identical "softmax" labels (`tests/fixtures/probe/circle-*.png`).
- Explanation quality: starting-point calibration, visible assumptions, counterfactual arithmetic,
  clarifying questions, refusal to diagnose without evidence, prompt-injection resistance.
- Real 401, 429 and timeout mapping, and abort propagation into a live request.
- Latency and cost.

## Not tested in this environment

- Any browser other than Chromium. The crop renderer relies on SVG `foreignObject` rasterisation,
  which Safari is known to block; expect `CROP_FAILED` there until an alternative path is added.
- Pen, touch, pinch-zoom and palm rejection (implemented, exercised with mouse and wheel only).
- A real IME (the guard is tested with synthetic composition events).
- macOS ⌘ shortcuts and reduced-motion cursor behaviour.
- Performance on a laptop. Container numbers are in `docs/perf.json`: on the 500-item board, p95
  frame interval 16.7 ms while panning and dragging (pinned at 60 Hz, so no dropped frames but no
  headroom figure), invocation feedback ~10 ms, first crop 115 ms, placement 22 ms.

## Known limitations

1. **Leaders back to the target are often omitted in the Demo walkthrough.** A leader is dropped
   whenever every candidate route would cross text, and in the stock layout the user's own question
   usually sits between the answer and its target. The answer still lands beside the target, the
   target is recorded in `relatesTo`, and the agent pointer and highlight show where it went, but
   brief §2 step 4 ("attached to the correct sum") is met by proximity rather than by a drawn line.
2. **A follow-up answer can land far from its question** when the nearby space is taken (scene C
   lands to the right of scene B's answer). Nothing overlaps.
3. Undo is linear; undo history resets on reload.
4. At low zoom the focus neighbourhood widens (120 CSS px in world units), so more nearby context
   is sent than at 100 %.
5. Asking with nothing selected and nothing new on a very large board returns "Select a smaller
   area" rather than guessing.
6. Layout does not avoid arrow-over-arrow crossings, and external leaders avoid text but not shapes.
7. Agent writes are additive only (by design for V1): corrections are added beside the original.
8. One tab per board is enforced by conflict detection on save, not by a lock.
9. The crop background is one level darker than the surface colour after rasterisation (cosmetic).
