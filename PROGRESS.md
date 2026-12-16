# Progress

Legend: [x] done and exercised · [~] implemented, not fully verified · [ ] not done

## M0 De-risk
- [x] Scaffold: strict TypeScript, ESLint, Prettier, Vitest, Playwright, shared zod contracts
- [x] Crop experiment: ink + math + text + bound leader rendered to PNG (`npm run probe:crop`)
- [x] Synthetic provider probe written (`npm run probe:live`), paired label images generated
- [~] Image support, output format and disabled tools: confirmed by offline dry run and contract
      tests only. **No live call has been made.**

## M1 First interaction
- [x] Camera, blank canvas, text, ink, selection
- [x] Reducer, undo, fixture adapter through the real validation and placement path
- [x] Selected/recent objects + crop sent to the bridge; answer placed beside the target
- [x] Editable items, bound leaders, one history transaction per contribution
- [x] Human and agent cursors with shared actor IDs; every command stamped at dispatch
- [~] Live adapter wired; hand-drawn-circle follow-up verified with the fixture only
- [x] §2 workflow run in a browser with screenshots

## M2 Dependable editor
- [x] Per-field attribution, recent change records, "Who changed this?" popover
- [x] Rectangles, ellipses, arrows, snapping, text width, grouping, duplicate, multi-select, move, delete
- [x] Text editing with IME guard, math, bold/code, pointer capture, gesture cancellation
- [x] Transaction history, reference cleanup, camera/selection kept out of the document
- [x] Persistence, save status, reload, import/export, recovery copy

## M3 Spatial understanding
- [x] Focus priorities, recent human changes, zoom-aware proximity, one-hop links
- [x] Two-crop case, image budgets, "Preview what is sent", privacy exclusions
- [x] Starting-point note and versioned prompt
- [ ] Novice vs experienced prompt variants against a real model

## M4 Legible responses and resilience
- [x] Measured layout, narrow-view stacking, labelled links, dense-board fallback
- [x] Cancellation, stale handling, error mapping, single-flight, duplicate suppression
- [x] Agent addition and connectors undo together

## M5 Trial with real questions
- [x] Deterministic suite
- [ ] Live cases (no credentials available)
- [x] README and verification report

## Next
1. Run `npm run probe:live` with real credentials and record results in `VERIFICATION.md`.
2. Run the ten live tasks in brief §19 and score them.
