<h1 align="center">Agent-native whiteboard</h1>

<p align="center">
  <b>Show an AI what you think. Point at the part that doesn't make sense.<br/>Get an editable explanation right there on the board.</b>
</p>

<p align="center">
  <img src="docs/screenshots/03-loop-followup.png" alt="A hand-drawn loop around one line of an explanation, the question 'Why these weights?' beside it, and a worked derivation placed next to it" width="920"/>
</p>

<p align="center">
  <code>no chat panel</code> · <code>local, single user</code> · <code>custom editor</code> · <code>every answer is editable board content</code>
</p>

---

A text object or a sketch on the board is the question. The answer is ordinary board content that
you can move, rewrite or contradict, and the next Ask sees what you changed. There is no sidebar,
no transcript and no prompt box.

> **Status.** The offline experience is covered by 498 unit tests and the browser specs. The live
> collaborator runs against a real model through the Codex CLI and is measured by the
> [evals](evals/README.md) below. [`VERIFICATION.md`](VERIFICATION.md) records what the original
> build did and did not verify.

## A collaborator at the board, not a chatbot beside it

<p align="center">
  <img src="docs/showcase/demo.gif" alt="A person draws a triangle by hand and asks for its corners to be labelled; the collaborator labels them, then sketches a house and a tree beside it stroke by stroke, recolours the roof when asked, and writes a note where the person points" width="920"/>
</p>

That recording is one unedited session with the real model, sped up 1.6x. You talk or type, and it
picks up the marker:

- **It draws while it thinks.** The first mark lands about 3 seconds after you stop talking, and
  each stroke grows on the board as the model writes it. Nothing waits for a finished answer.
- **It works on your marks.** It reads what you drew by hand, labels the corners of *your*
  triangle, finishes *your* diagram, and edits its own earlier drawing in place when you say
  "make the roof red".
- **"Here" means here.** Point with the cursor and say "write it right here".
- **You can talk over it.** A new instruction stops the stroke in progress and takes over.
  `Esc` stops it. One `⌘Z` takes back a whole turn.
- **Everything it makes is yours.** Strokes, boxes, text and tables are ordinary board objects you
  can move, restyle or erase. They are not an image.

A chat assistant can hand you a picture or a file. It cannot stand at your whiteboard.

<p align="center">
  <img src="docs/showcase/gallery.png" alt="Nine boards drawn by the collaborator: a house with a garden, analytics screens, a checkout flow, the solar system, a comparison table, a bar chart, a landing page wireframe, a smiley drawn inside the person's own circle, and a bicycle" width="920"/>
</p>

### Measured, not claimed

<p align="center">
  <img src="docs/showcase/scores.svg" alt="Eval results by kind of request" width="760"/>
</p>

25 live cases covering sketches, diagrams, tables, charts, UI screens, quick questions, follow-up
edits, hand-drawn input, pointing, handing over the marker and interrupting. Each board is checked
three ways: did it do the right kind of thing, are there layout defects (measured on the board
itself), and would a stronger vision model keep it. Full table in
[`docs/showcase/eval-report.md`](docs/showcase/eval-report.md); how to run it in
[`evals/README.md`](evals/README.md).

## The interaction, in five frames

These are real screenshots from the automated walkthrough, using the built-in **Demo** provider
(a deterministic script, not AI, and labelled as such everywhere it writes).

| | |
|---|---|
| **1. Type a question anywhere.** Double-click, type, press `Ctrl/⌘ + Enter`. | **2. The answer lands beside it.** Lead line, a visible assumption, a small calculation. All of it editable. |
| <img src="docs/screenshots/01-question.png" width="440" alt="A question typed on an empty board"/> | <img src="docs/screenshots/02-first-answer.png" width="440" alt="The first answer placed below the question"/> |
| **3. Circle the step you don't follow.** A rough loop and "Why these weights?" is enough; you don't select anything. | **4. Change a number and ask again.** Edit `[8, 4]` to `[8, 12]`, write "Same weights?". The output is recomputed and the old result is flagged. |
| <img src="docs/screenshots/03-loop-followup.png" width="440" alt="A loop around one line and a local derivation"/> | <img src="docs/screenshots/04-counterfactual.png" width="440" alt="A counterfactual answer with a Check note"/> |

**5. Sketch your own reading and have it compared.** "So Q is the information returned?" gets two
aligned columns with the same inputs and one changed assumption.

<p align="center"><img src="docs/screenshots/05-alternatives.png" width="760" alt="Two aligned columns comparing two weightings"/></p>

One undo removes exactly one contribution. Redo restores it without another model call. Reload and
it is all still there.

## What the model sees

On Ask, the app sends the focused region twice over: as **structured objects** (exact text, IDs,
bindings, who wrote what) and as a **rendered image** (so a loop, an arrow or a question mark keeps
its spatial meaning). The image is drawn by the same code as the board, minus everything that
isn't yours.

| On screen | Sent to the model |
|---|---|
| <img src="docs/screenshots/crop-live.png" width="420" alt="A region of the live board"/> | <img src="docs/screenshots/crop-model.png" width="420" alt="The same region as rendered for the model: no grid, selection or controls"/> |

**Document menu → Preview what is sent** shows the exact payload before anything leaves.

## It leaves your work alone

| Dense board | Failure |
|---|---|
| <img src="docs/screenshots/06-dense-board.png" width="440" alt="An answer placed outside a crowded area"/> | <img src="docs/screenshots/07-failure-state.png" width="440" alt="A provider limit notice with Retry; the board is unchanged"/> |
| Answers are measured with the real fonts and placed in free space. Nothing existing is moved, resized or covered. | A failed, stale, cancelled or malformed reply changes nothing on the board. No partial answers. |

Also in the box:

- **Two cursors, one board.** The agent has its own labelled pointer that stays anchored to what
  you asked about while you keep working elsewhere. It never moves your camera or selection.
- **Honest authorship.** Select anything and ask "Who changed this?": *Created by Claude · Moved by
  you · Text unchanged.* Stamps survive moving, rewriting, duplicating, undo, reload and export.
- **A real editor.** Freehand ink, text with `**bold**`, `` `code` `` and `$TeX$`, rectangles,
  ellipses, bound arrows, grouping, duplicate, marquee, resize, infinite pan and zoom.
- **Local first.** Autosave to IndexedDB, JSON export/import validated before it touches your board.

## Quick start

Requires Node 22+.

```bash
npm ci
npm run dev        # bridge on 127.0.0.1:8787 + Vite on http://127.0.0.1:5173
```

Open <http://127.0.0.1:5173> and try the Demo walkthrough:

1. Double-click the canvas, type `Why do we need separate Q and V in attention?`, press **Ctrl/⌘ + Enter**.
2. Press **P**, draw a loop around `Softmax gives weights [0.75, 0.25].`, press **V**, double-click
   beside it, type `Why these weights?`, press **Ctrl/⌘ + Enter**.
3. Double-click `Values are [8, 4].`, change it to `[8, 12]`, click away. Type `Same weights?`
   nearby and ask.
4. Type `so Q is the information returned?` and ask.
5. **Ctrl/⌘ + Z**, **Ctrl/⌘ + Shift + Z**, reload.

Anything else you ask the Demo provider gets a single note saying the example needs a live model.

## Using a live model

The running whiteboard has its own inference adapter: a loopback Node bridge that calls the
**Claude Agent SDK for TypeScript** (`@anthropic-ai/claude-agent-sdk` 0.3.348) with one fresh,
short-lived query per Ask. Set these in the **server** environment (a `.env` file is not loaded
automatically; see `.env.example`):

```bash
npm run probe:live                                       # opt-in check first; calls the provider, may cost money
BOARD_PROVIDER=claude ANTHROPIC_API_KEY=... npm run dev
```

| Variable | Default | Meaning |
|---|---|---|
| `BOARD_PROVIDER` | `fixture` | `fixture` (Demo), `claude` (live) or `codex` (live, headless Codex CLI). |
| `BOARD_MODEL` | SDK default | Optional model override. |
| `BOARD_TIMEOUT_MS` | `75000` | End-to-end budget per Ask. |
| `BOARD_PORT` | `8787` | Loopback port for the bridge. |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` | – | Provider credentials. `CLAUDE_CODE_USE_BEDROCK` / `CLAUDE_CODE_USE_VERTEX` are also recognised. |
| `BOARD_ALLOW_CLI_LOGIN` | unset | Set to `1` only if you deliberately want the bridge to use this machine's Claude Code login. It is never assumed. |

With `BOARD_PROVIDER=claude` and no credentials, the status chip reads **Unavailable** and Ask says
so. A live failure never falls back to a Demo answer.

### Board commands in plain words

Type or say a short instruction and Ask, and the board does it at once without calling the model:
"clear the screen", "start a new note called Physics 101", "rename this board to Week 3",
"undo that", "zoom to fit". The command line itself never stays on the board. Clearing is one ⌘Z
away; a new board keeps the previous one as a recovery copy. Anything longer or not matching a
command goes to the model as usual (`src/editor/commands.ts`).

### Spatial awareness and editing

The image sent to the model carries a faint labelled world-coordinate grid and a small ID tag on
every object, and the request lists the visible area and the empty rectangles in it. The model may
choose where its answer goes (`at`); the board keeps that spot if nothing would overlap, otherwise
it moves the answer to the nearest free place. Follow-ups can change what is already there with
`edits` (delete, update text, move) and rewire the remaining objects, so "remove the residual
connections" edits the diagram in place instead of drawing a second one. The last few questions
and answers on the board are sent as conversation context, and a typed follow-up includes the
previous answer while it is on screen. One ⌘Z undoes a whole answer, edits included.

### Freeform drawing

Answers are not limited to boxes and arrows. The model can return a `drawing`: paths (straight or
smooth curves, open or closed, filled), rectangles, ellipses, arrows, free text and maths, and
`plot` shapes that draw axes and the curve of a function such as `sin(x)/x` (evaluated by a small
safe parser in `shared/mathexpr.ts`, never `eval`). A `local` drawing is laid out on its own canvas
and placed in free space as one group; a `world` drawing uses board coordinates so it can circle,
underline or point at things already on the board. The prompt tells the model to pick the form that
fits the question and to keep flowcharts for actual pipelines.

### Ink drawing programs

For pictures with many parts, curves or repetition (a bicycle, a neuron, a tree), the model can
answer with a short JavaScript `program` in the drawing language of
[Ink](https://github.com/Vishruth-Sham/Ink) (installed as the `ink-board` dependency). The server
runs it in Ink's QuickJS sandbox on a throwaway in-memory Ink board (1.2 s, 32 MB, no DOM, Node,
network or timers), flattens the marks into an ordinary local drawing with colours snapped to the
board palette, and sends only that drawing to the browser. If the program fails, the model gets the
error and one retry. Errors and the program text show in the developer panel.

### Developer panel

Press **`** (backtick) or the small `</>` button at bottom left to open a side panel with what the
model is doing and every error: the question sent, the model's thinking (reasoning summaries, when
the model emits them), its raw answer, any tool use, token counts, server errors with the
provider's own message, and browser errors. `npm run dev` turns the server side on (`BOARD_DEV=1`);
set `BOARD_DEV=0` to turn it off. Without it the panel shows browser errors only. The stream is
served on the loopback bridge at `/api/dev/events` and is never enabled in `preview`.

### Speak to ask

Hold **M** on the board, speak, and release to ask. The words are written on the board under the
pointer and asked exactly as if typed and sent with ⌘/Ctrl Enter. Escape while holding cancels.
It uses the browser's Web Speech API (Chrome or Safari; the browser asks for microphone access the
first time, and Chrome sends the audio to its speech service).

### Codex (headless)

`BOARD_PROVIDER=codex npm run dev` sends each Ask to `codex exec` (`server/providers/codexExec.ts`)
using the Codex CLI's own login (`codex login`, or `OPENAI_API_KEY`). Each run is ephemeral, in an
empty temp directory, with a read-only sandbox, user config and rules ignored, and the reply
constrained by `--output-schema`. The Codex CLI cannot be started with zero tools, so its shell
exists but is sandboxed read-only in that empty directory. The model comes from the top of
`~/.codex/config.toml` (override with `BOARD_MODEL`); reasoning effort is `medium` unless
`BOARD_REASONING_EFFORT` says otherwise. The CLI
bundled with the ChatGPT desktop app is preferred when installed, since it can reach newer models;
set `CODEX_BIN` to use another.

**How the adapter is locked down** (`server/providers/claudeAgent.ts`): built-in tools disabled, no
settings sources, MCP servers, plugins, hooks, skills or sub-agents, an empty temporary working and
config directory, an explicit environment allowlist, schema-constrained output, three turns at
most. The SDK's init metadata is inspected on every call and the request fails closed if any tool
other than the internal structured-output tool is present. The only effect a model response can
have is the insertion of validated board objects.

### Live collaborator

With `BOARD_PROVIDER=codex` the board's AI works like a second person at the board instead of a
question box. Say something (hold M) or type it and press ⌘/Ctrl Enter, and it starts drawing
within two to three seconds: its cursor moves, strokes grow on screen while the model is still
writing them, text wipes in. Nothing waits for the end of the answer.

![A stroke in progress](docs/screenshots/live-stroke-in-progress.png)

- **It draws, not just boxes.** Besides boxes, text, arrows and plots it has a marker: `svg`
  strokes with curves, so "draw a cat next to a tree", "sketch a neuron and label the parts" or
  "circle the hidden layer in red" come out as sketches.
- **It edits in place.** "Make the sun orange", "rename that", "move it down" change the existing
  marks. It remembers the names of what it drew, and the conversation, across turns.
- **Talk over it.** A new instruction takes over from the one in progress; what was drawn stays.
  Escape stops it. One ⌘Z removes a whole turn.
- **Speech stays speech.** Hold-M words go straight to the collaborator, with the pointer position
  as "here", and are not typed onto the board. A short spoken reply ("No, 91 is 7 × 13.") shows as
  a caption and is read aloud. A typed instruction that is only a command is removed once done.
- **Pass the marker.** ⌘/Ctrl Enter with nothing typed means "your turn": it looks at what you
  just drew or selected and continues.

How it works: the bridge keeps one `codex app-server` process open with one conversation per
board (`server/live.ts`), so there is no process start-up per ask and the model streams tokens.
Its reply is JSON Lines, one drawing operation per line (`shared/live.ts`); `POST /api/live`
validates and forwards each line the moment it completes, plus the unfinished stroke a few times
a second. The page applies each operation as it arrives (`src/agent/live.ts`,
`src/agent/liveOps.ts`). A bad line is skipped, never the whole turn. The board image is sent only
when there is handwriting to read, because it is the slow part.

| Variable | Default | Meaning |
| --- | --- | --- |
| `BOARD_LIVE` | on for Codex | `0` turns the live collaborator off and restores one-answer-at-a-time Ask. `1` with the Demo provider streams a scripted drawing. |
| `BOARD_LIVE_MODEL` | `gpt-6.2-sol` | Model for live turns, independent of the Codex config. Time to first token on a warm session: `gpt-6-luna` about 1.0 s, `gpt-6.2-sol` about 1.4 s, `gpt-6.3-astra` about 2.4 s. Sol draws clearly better than Luna. |
| `BOARD_LIVE_EFFORT` | `low` | Reasoning effort for live turns. |

## Privacy and data flow

```
canvas input -> document commands -> versioned board -> IndexedDB (this browser only)
                                         |
              Ask (explicit only) -> focus + crop -> POST /api/ask (loopback) -> provider
                                         |
                    validated proposal -> measure + place -> one undoable transaction
```

- Nothing is sent until you press Ask. No background calls, no analytics.
- An Ask sends only the focused region (text, outlines, one or two PNG crops) and your optional
  starting-point note. In Demo mode it never leaves the machine. The first Live Ask in a browser
  asks for confirmation.
- The bridge binds to `127.0.0.1`, checks `Host` and `Origin`, accepts JSON only, caps payloads at
  7 MiB and runs one request at a time. Don't expose it publicly: it is an unauthenticated proxy to
  your provider credentials.
- Credentials live only in the server process environment. Logs record timings, sizes and status
  codes, never content.

Boards live in this browser's IndexedDB (database `agent-whiteboard`). Back up with **Document menu
→ Export JSON**. An import replaces the board only after it validates, and the replaced board is
kept as a recovery copy. If the same board is open in two tabs, the stale tab refuses to overwrite.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Bridge and Vite dev server together; `/api` is proxied same-origin. |
| `npm run build` / `npm run preview` | Production bundle, then one loopback origin serving `dist/` and `/api` on `:8787`. |
| `npm run typecheck` / `npm run lint` | Strict `tsc`, ESLint. |
| `npm test` | Vitest unit suite. No network. |
| `npm run test:e2e` | Playwright acceptance suite against a production build with the Demo provider. |
| `npm run probe:crop` | Crop-fidelity experiment; regenerates `tests/fixtures/probe/*.png`. |
| `npm run probe:live` | **Opt-in, may incur cost.** Paired-image grounding, text-only, cancellation, malformed output. |

Browser tests need Chromium for Playwright 1.63 (`npx playwright install chromium`, or set
`PW_CHROMIUM_PATH` to an existing binary).

## Keyboard

| Action | Keys |
|---|---|
| Select / Draw / Text / Rectangle / Ellipse / Arrow | `V` `P` `T` `R` `O` `A` |
| Ask · Stop | `Ctrl/⌘ + Enter` · `Esc` |
| Pan | hold `Space` and drag, middle-drag, or scroll |
| Zoom · Fit all · Fit selection | `Ctrl/⌘ + wheel`, `+` / `−` · `Shift+1` · `Shift+2` |
| Undo · Redo | `Ctrl/⌘ + Z` · `Ctrl/⌘ + Shift + Z` |
| Duplicate · Group · Ungroup · Delete | `Ctrl/⌘ + D` · `Ctrl/⌘ + G` · `Ctrl/⌘ + Shift + G` · `Delete` |
| Edit text · nudge | double-click or `Enter` · arrow keys (`Shift` for 16) |

## Code map

| Path | Owns |
|---|---|
| `shared/contracts.ts` | Request, proposal, status and error schemas; limits; `checkProposal`. Used by both sides. |
| `src/board/` | Document schema, pure commands, history, geometry and hit tests. No DOM. |
| `src/editor/` | Store, the single dispatcher, pointer state machine, keyboard. |
| `src/render/` | SVG marks, text/math HTML, measurement, the model-crop renderer. |
| `src/agent/` | Focus resolution, request builder, layout and placement, run lifecycle. |
| `src/storage/` | IndexedDB, coalesced saves, conflict detection. |
| `src/ui/` | Canvas, floating controls, dialogs. |
| `server/` | Loopback bridge, versioned prompt, Demo and Claude Agent SDK providers. |
| `tests/` | Unit tests, Playwright specs, probe fixtures. |

## Where it departs from the brief's defaults

- **"Recent" comes from item stamps**, not a separate edit list, so it survives reload and can't
  mistake undo or redo for a new question.
- **Crops go through an SVG `foreignObject`** with the same markup, CSS and embedded fonts as the
  live board. Verified in Chromium only; Safari is known to block this technique.
- **Undo is linear**, and text always stacks above vector marks.
- **A leader that would cross text is omitted** and the link is kept as a `relatesTo` hint. In the
  Demo walkthrough this happens often, so answers sit beside their target without a drawn line.

More: the build brief is [`docs/BRIEF.md`](docs/BRIEF.md), milestone status is in
[`PROGRESS.md`](PROGRESS.md), and known limitations are listed in [`VERIFICATION.md`](VERIFICATION.md).
