<h1 align="center">Agent-native whiteboard</h1>

<p align="center">
  <b>A whiteboard with an AI collaborator standing at it.<br/>Talk or type, and it draws, writes and edits on the same board as you, live.</b>
</p>

<p align="center">
  <img src="docs/showcase/demo.gif" alt="On the dark board, a person draws a triangle by hand and asks for its corners to be labelled; the collaborator labels them, sketches a house and a tree beside it stroke by stroke, recolours the roof and adds a sun when asked, lays out a tea-making flowchart where the person points, and writes a note" width="920"/>
</p>

<p align="center">
  <code>no chat panel</code> · <code>draws while it thinks</code> · <code>Codex or Sonnet</code> · <code>hand-drawn</code> · <code>everything it makes is editable</code>
</p>

---

## A collaborator at the board, not a chatbot beside it

The recording above is one unedited session with Sonnet, sped up 1.6x. You talk or type, and it
picks up the marker:

- **It draws while it thinks.** The first mark lands about 3 seconds after you stop talking, and
  each stroke grows on the board as the model writes it. Nothing waits for a finished answer.
- **It works on your marks.** It reads what you drew by hand, labels the corners of *your*
  triangle, finishes *your* diagram, and edits its own earlier drawing in place when you say
  "make the roof red".
- **"Here" means here.** Point with the cursor and say "write it right here".
- **You can talk over it.** A new instruction stops the stroke in progress and takes over.
  `Esc` stops it. One `⌘Z` takes back a whole turn.
- **It lays out diagrams properly.** For a flowchart, tree or state machine it lists the nodes and
  edges and [dagre](https://github.com/dagrejs/dagre) places them, drawn box by box. When its turn
  ends, a tidy pass straightens what it drew: rows line up, near-even gaps get even, loose arrow
  ends attach, labels move off lines. That is part of the same undo.
- **The view follows it.** When it draws off screen, the view glides there, unless you moved the
  view yourself during the turn.
- **Two models, one switch.** Pick **Codex** or **Sonnet** next to Ask. Settings › Models sets a
  main and a backup: if the main one fails or hits its usage limit before drawing, the backup takes
  the same turn, and the status names whichever one is actually drawing.
- **Everything it makes is yours.** Strokes, boxes, text and tables are ordinary board objects you
  can move, restyle or erase. They are not an image.

A chat assistant can hand you a picture or a file. It cannot stand at your whiteboard.

### A board that looks drawn

- **Dark by default**, with no dot grid. The document menu switches to the light board; colours are
  chosen once and mapped for each theme, and the images sent to the model stay light.
- **Hand-drawn lines.** Shapes, arrows and straight strokes are drawn with
  [roughjs](https://roughjs.com/), each with a wobble seeded from its id so it never shimmers while
  redrawn. Board text is in Excalifont, Excalidraw's handwriting font. The menu has *Clean lines*
  if you prefer crisp shapes.
- **A marker pen.** Your strokes get pressure-like width from
  [perfect-freehand](https://github.com/steveruizok/perfect-freehand), while you draw too.
- **A shape pen (`S`).** Draw a rough box, circle, diamond, line or arrow and it snaps to a clean
  one, with an arrow attached to whatever its ends touch. It uses a port of Excalidraw's shape
  recognizer.
- **Excalidraw's palette** (Open Color): strong inks with soft fills on the light board, bright
  inks with deep fills on the dark one.

Everything borrowed here is MIT or OFL licensed.

<p align="center">
  <img src="docs/showcase/gallery.png" alt="Nine boards drawn by the collaborator: a house with a garden, analytics screens, a checkout flow, the solar system, a comparison table, a bar chart, a landing page wireframe, a smiley drawn inside the person's own circle, and a bicycle" width="920"/>
</p>

### Measured, not claimed

<p align="center">
  <img src="docs/showcase/scores.svg" alt="Eval results by kind of request" width="760"/>
</p>

25 live cases, 25 passing on the latest run (three of them on a rerun after a test-harness fix), covering sketches, diagrams, tables, charts, UI screens, quick questions, follow-up
edits, hand-drawn input, pointing, handing over the marker and interrupting. Each board is checked
three ways: did it do the right kind of thing, are there layout defects (measured on the board
itself), and would a stronger vision model keep it. Full table in
[`docs/showcase/eval-report.md`](docs/showcase/eval-report.md); how to run it in
[`evals/README.md`](evals/README.md).

## Quick start

Requires Node 22+ and, for the live collaborator, either the Codex CLI signed in on this machine
(`codex login`, or the ChatGPT desktop app, whose bundled CLI is used when present) or the Claude
Code CLI signed in (`claude`, then `/login`) for Sonnet. No API key is needed for either.

```bash
npm ci
BOARD_PROVIDER=codex npm run dev     # bridge on 127.0.0.1:8787 + Vite on http://127.0.0.1:5173
```

Open <http://127.0.0.1:5173>. The chip at the top right reads **Live** once the collaborator is
warm, a few seconds after start. The picker beside it chooses Codex or Sonnet. The first time you ask, the browser confirms that board content
will be sent to the model.

| To do this | Do this |
|---|---|
| Ask by voice | Hold `M`, speak, release. Your words are not typed onto the board. |
| Ask by typing | Double-click the board, type, press `⌘/Ctrl + Enter`. A line that is only an instruction is removed once it is done. |
| "Here", "this", "that" | Select something or leave the cursor where you mean, then ask. |
| Hand over the marker | `⌘/Ctrl + Enter` with nothing typed. It continues what you just drew. |
| Change something it drew | Just say it: "make the roof red", "rename that to Deploy", "delete the sun". |
| Interrupt | Start a new instruction, or press `Esc`. What is already drawn stays. |
| Take a turn back | `⌘/Ctrl + Z` removes the whole turn. |

Voice uses the browser's Web Speech API (Chrome or Safari). The browser asks for the microphone
the first time, and Chrome sends the audio to its own speech service. A short spoken answer comes
back as a caption and is read aloud in one fixed voice: an American English female voice by
default (Samantha on macOS), changeable under Settings › Models › Voice.

**No Codex login?** `npm run dev` on its own starts the built-in **Demo** provider, a deterministic
script (not AI, and labelled as such) that plays the walkthrough further down.

## How the collaborator works

The model never touches pixels. It writes small drawing actions and the board carries each one out
the moment it arrives.

```
you speak or type
   -> the page describes the board: every object with its ID, position and text, your cursor,
      your selection, what you changed last, where the free space is
      (plus a picture of the board when there is handwriting to read)
   -> POST /api/live on the loopback bridge
   -> one long-lived `codex app-server` process (or a Claude Agent SDK session for Sonnet),
      one conversation per board, tools off
   -> the model streams JSON Lines, one action per line
   -> the bridge checks each line and forwards it at once, and forwards the stroke that is
      still being written several times a second
   -> the page turns each action into ordinary board objects behind the collaborator's cursor
```

The actions it can write (`shared/live.ts`):

| Action | What it does |
|---|---|
| `frame` | Starts a new picture: the board finds free space of that size, and later coordinates are relative to it. |
| `svg` | A marker stroke as SVG path data. Curves come out smooth, straight segments stay straight with sharp corners. This is how it sketches. |
| `box`, `text`, `arrow` | A rectangle or ellipse with centred text, free text or maths, an arrow that attaches to objects and follows them (with optional bend points). |
| `graph` | Nodes and edges for a flowchart, tree or state machine. The board lays them out with dagre and draws them box by box. |
| `table` | A ruled table whose column widths fit the text. |
| `plot` | Axes and the curve of a function such as `sin(x)/x`, evaluated by a small safe parser (never `eval`). |
| `path` | A stroke through listed points. |
| `edit`, `move`, `style`, `delete` | Changes to things already on the board, by ID or by the name it gave them earlier. |
| `look` | Brings a region into view. |
| `say` | A short spoken reply instead of writing. |

A bad line is skipped, never the whole turn. Arrows wait until both ends exist. Text written
straight onto the board is nudged off anything it would cover. When the turn ends, a deterministic
tidy pass straightens its marks (`src/agent/tidy.ts`). Each turn is one undo step.

Typical cost of a turn, as measured by the evals: about 19,000 input tokens (mostly the Codex
harness, largely cached) and 30 to 1,200 output tokens, at roughly 50 tokens a second. The first
mark lands about 3 seconds after the ask (median 3.1 s); a whole turn takes 2 to 25 seconds
depending on how much there is to draw.

| Variable | Default | Meaning |
|---|---|---|
| `BOARD_PROVIDER` | `fixture` | `codex` for the live collaborator (Codex and Sonnet). `fixture` is the Demo. `claude` is the classic one-answer Ask through the Claude Agent SDK (below). |
| `BOARD_LIVE` | on for Codex | `0` turns the live collaborator off and restores one-answer-at-a-time Ask. `1` with the Demo provider streams a scripted drawing. |
| `BOARD_LIVE_MODEL` | `gpt-6.2-sol` | Model for live turns, independent of your Codex config. Time to first token on a warm session: `gpt-6-luna` about 1.0 s, `gpt-6.2-sol` about 1.4 s, `gpt-6.3-astra` about 2.4 s. Sol draws clearly better than Luna. |
| `BOARD_LIVE_EFFORT` | `low` | Reasoning effort for live turns. |
| `BOARD_CLAUDE_MODEL` | `claude-sonnet-5-5` | Model when you pick **Sonnet** in the picker next to Ask. It runs through the Agent SDK with your `claude` CLI login (run `claude` and `/login` once), no API key, no tools. Measured on 6 eval cases: first mark 1.9 to 7 s, whole turn 3 to 10 s. Stronger than Codex on diagrams and worked answers, weaker on sketches. `BOARD_SONNET=0` hides it. |
| `BOARD_CLAUDE_EFFORT` | `low` | Reasoning effort for Sonnet turns. |
| `CODEX_BIN` | ChatGPT app's CLI, else `codex` | Which Codex CLI to run. |
| `BOARD_PORT` | `8787` | Loopback port for the bridge. |
| `BOARD_DEV` | `1` under `npm run dev` | Developer panel traces. |

The session runs in an empty temporary directory with a read-only sandbox and approvals off, and
the bridge refuses anything Codex asks of it. The only effect a turn can have is its validated
actions on the board.

## Evals

```bash
node evals/run.mjs --out evals/results/today     # 25 live cases, about 8 minutes
node evals/judge.mjs evals/results/today         # vision judge
node evals/report.mjs evals/results/today        # report.md, gallery.png, scores.svg
node evals/demo.mjs --collaborator sonnet --diagram   # re-records the GIF at the top
```

They run the real app with the real model, so the dev server must be up with
`BOARD_PROVIDER=codex`. What each layer checks, and how to read the results, is in
[`evals/README.md`](evals/README.md).

## Board commands in plain words

Type or say a short instruction and Ask, and the board does it at once without calling the model:
"clear the screen", "start a new note called Physics 101", "rename this board to Week 3",
"undo that", "zoom to fit". The command line itself never stays on the board. Clearing is one ⌘Z
away; a new board keeps the previous one as a recovery copy. Anything longer or not matching a
command goes to the model as usual (`src/editor/commands.ts`).

## Developer panel

Press **`** (backtick) or the small `</>` button at bottom left to open a side panel with what the
model is doing and every error: the question sent, the model's thinking (reasoning summaries, when
the model emits them), its raw answer, any tool use, token counts, server errors with the
provider's own message, and browser errors. `npm run dev` turns the server side on (`BOARD_DEV=1`);
set `BOARD_DEV=0` to turn it off. Without it the panel shows browser errors only. The stream is
served on the loopback bridge at `/api/dev/events` and is never enabled in `preview`.

## Classic Ask: one answer at a time

Before the live collaborator, the board answered each Ask with a single validated proposal placed
beside what you asked about. That mode is still here. It is what the Demo provider and
`BOARD_PROVIDER=claude` use, and what Codex uses with `BOARD_LIVE=0`.

### The interaction, in five frames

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

### What the model sees in classic Ask

On Ask, the app sends the focused region twice over: as **structured objects** (exact text, IDs,
bindings, who wrote what) and as a **rendered image** (so a loop, an arrow or a question mark keeps
its spatial meaning). The image is drawn by the same code as the board, minus everything that
isn't yours.

| On screen | Sent to the model |
|---|---|
| <img src="docs/screenshots/crop-live.png" width="420" alt="A region of the live board"/> | <img src="docs/screenshots/crop-model.png" width="420" alt="The same region as rendered for the model: no grid, selection or controls"/> |

**Document menu → Preview what is sent** shows the exact payload before anything leaves.

### It leaves your work alone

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

### Try the Demo walkthrough

```bash
npm ci
npm run dev
```

1. Double-click the canvas, type `Why do we need separate Q and V in attention?`, press **Ctrl/⌘ + Enter**.
2. Press **P**, draw a loop around `Softmax gives weights [0.75, 0.25].`, press **V**, double-click
   beside it, type `Why these weights?`, press **Ctrl/⌘ + Enter**.
3. Double-click `Values are [8, 4].`, change it to `[8, 12]`, click away. Type `Same weights?`
   nearby and ask.
4. Type `so Q is the information returned?` and ask.
5. **Ctrl/⌘ + Z**, **Ctrl/⌘ + Shift + Z**, reload.

Anything else you ask the Demo provider gets a single note saying the example needs a live model.

### Classic Ask with a live model

```bash
npm run probe:live                                       # opt-in check first; calls the provider, may cost money
BOARD_PROVIDER=claude ANTHROPIC_API_KEY=... npm run dev  # Claude Agent SDK, one short-lived query per Ask
BOARD_PROVIDER=codex BOARD_LIVE=0 npm run dev            # `codex exec` per Ask, with the CLI's own login
```

Set these in the **server** environment (a `.env` file is not loaded automatically; see
`.env.example`).

| Variable | Default | Meaning |
|---|---|---|
| `BOARD_MODEL` | provider default | Model for classic Ask. For Codex the default comes from the top of `~/.codex/config.toml`. |
| `BOARD_REASONING_EFFORT` | `medium` | Reasoning effort for classic Ask with Codex. |
| `BOARD_TIMEOUT_MS` | `75000` | End-to-end budget per Ask. |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` | – | Credentials for `claude`. `CLAUDE_CODE_USE_BEDROCK` / `CLAUDE_CODE_USE_VERTEX` are also recognised. |
| `BOARD_ALLOW_CLI_LOGIN` | unset | Set to `1` only if you deliberately want the bridge to use this machine's Claude Code login. It is never assumed. |

With `BOARD_PROVIDER=claude` and no credentials, the status chip reads **Unavailable** and Ask says
so. A live failure never falls back to a Demo answer.

In classic Ask the model can place its answer itself, edit what is already there, and draw:

- **Placement and edits.** The image sent to the model carries a faint labelled world-coordinate grid and a small ID tag on every object, and the request lists the visible area and the empty rectangles in it. The model may choose where its answer goes (`at`); the board keeps that spot if nothing would overlap, otherwise it moves the answer to the nearest free place. Follow-ups can change what is already there with `edits` (delete, update text, move) and rewire the remaining objects, so "remove the residual connections" edits the diagram in place instead of drawing a second one. The last few questions and answers on the board are sent as conversation context, and a typed follow-up includes the previous answer while it is on screen. One ⌘Z undoes a whole answer, edits included.
- **Freeform drawing.** Answers can be a `drawing` of paths, shapes, arrows, text, maths and
  function plots, laid out on its own canvas or in board coordinates so it can circle or underline
  what is there.
- **Ink programs.** For pictures with many parts the model can answer with a short JavaScript
  program in the drawing language of [Ink](https://github.com/Vishruth-Sham/Ink) (the `ink-board`
  dependency). The server runs it in Ink's QuickJS sandbox (1.2 s, 32 MB, no DOM, Node, network or
  timers) and sends only the flattened drawing to the browser.
- **Codex per Ask.** Each run is ephemeral, in an empty temp directory, with a read-only sandbox,
  user config and rules ignored, and the reply constrained by `--output-schema`.

**How the adapter is locked down** (`server/providers/claudeAgent.ts`): built-in tools disabled, no
settings sources, MCP servers, plugins, hooks, skills or sub-agents, an empty temporary working and
config directory, an explicit environment allowlist, schema-constrained output, three turns at
most. The SDK's init metadata is inspected on every call and the request fails closed if any tool
other than the internal structured-output tool is present. The only effect a model response can
have is the insertion of validated board objects.

## Privacy and data flow

```
canvas input -> document commands -> versioned board -> IndexedDB (this browser only)
                                         |
         you ask (explicit only) -> board description (+ image) -> loopback bridge -> provider
                                         |
                       validated actions -> measured and placed -> one undoable turn
```

- Nothing is sent until you ask. No background calls, no analytics.
- A live turn sends what you said, the objects in and around your view (ID, kind, position, text,
  up to 140 of them), your cursor and selection, and a picture of the visible board only when it
  contains freehand ink. Classic Ask sends only the focused region. In Demo mode nothing leaves
  the machine. The first live ask in a browser asks for confirmation.
- With Codex, requests go out through the Codex CLI under your own login, and with Sonnet through
  the Claude Agent SDK under your `claude` CLI login. With classic `claude`, through
  the Claude Agent SDK with the credentials in the server environment.
- The bridge binds to `127.0.0.1`, checks `Host` and `Origin`, accepts JSON only and caps
  payloads. Don't expose it publicly: it is an unauthenticated proxy to your model access.
- Logs record timings, sizes and status codes, never content. The developer panel shows content,
  on this machine only, and only under `npm run dev`.

Boards live in this browser's IndexedDB (database `agent-whiteboard`). Back up with **Document menu
→ Export JSON**. An import replaces the board only after it validates, and the replaced board is
kept as a recovery copy. If the same board is open in two tabs, the stale tab refuses to overwrite.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Bridge and Vite dev server together; `/api` is proxied same-origin. |
| `npm run build` / `npm run preview` | Production bundle, then one loopback origin serving `dist/` and `/api` on `:8787`. |
| `npm run typecheck` / `npm run lint` | Strict `tsc`, ESLint. |
| `npm test` | Vitest unit suite (534 tests). No network. |
| `npm run test:e2e` | Playwright acceptance suite against a production build with the Demo provider. |
| `node evals/run.mjs` | Live evals against the running app. **Calls the model.** |
| `npm run probe:crop` | Crop-fidelity experiment; regenerates `tests/fixtures/probe/*.png`. |
| `npm run probe:live` | **Opt-in, may incur cost.** Classic Ask checks: paired-image grounding, text-only, cancellation, malformed output. |

Browser tests need Chromium for Playwright 1.63 (`npx playwright install chromium`, or set
`PW_CHROMIUM_PATH` to an existing binary).

## Keyboard

| Action | Keys |
|---|---|
| Select / Draw / Shape pen / Text / Rectangle / Ellipse / Arrow | `V` `P` `S` `T` `R` `O` `A` |
| Ask · Stop | `Ctrl/⌘ + Enter` · `Esc` |
| Speak to ask | hold `M`, release to send, `Esc` while holding to cancel |
| Developer panel | `` ` `` |
| Pan | hold `Space` and drag, middle-drag, or scroll |
| Zoom · Fit all · Fit selection | `Ctrl/⌘ + wheel`, `+` / `−` · `Shift+1` · `Shift+2` |
| Undo · Redo | `Ctrl/⌘ + Z` · `Ctrl/⌘ + Shift + Z` |
| Duplicate · Group · Ungroup · Delete | `Ctrl/⌘ + D` · `Ctrl/⌘ + G` · `Ctrl/⌘ + Shift + G` · `Delete` |
| Edit text · nudge | double-click or `Enter` · arrow keys (`Shift` for 16) |

## Code map

| Path | Owns |
|---|---|
| `shared/live.ts`, `shared/svgPoints.ts` | Live action schema, the streaming line parser, SVG path data to ink. Used by both sides. |
| `server/live.ts` | The persistent Codex and Sonnet sessions, the collaborator's instructions, one conversation per board, fallback. |
| `src/agent/live.ts`, `src/agent/liveOps.ts` | Describing the board for a turn; applying each action as it arrives; following it with the view. |
| `src/agent/graph.ts`, `src/agent/tidy.ts`, `src/agent/speech.ts` | Graph layout with dagre; the end-of-turn tidy pass; the pinned speaking voice. |
| `shared/contracts.ts` | Classic Ask request, proposal, status and error schemas; limits. |
| `src/board/` | Document schema, pure commands, history, geometry and hit tests. No DOM. |
| `src/editor/` | Store, the single dispatcher, pointer state machine, shape recognizer, keyboard, voice, plain-words commands. |
| `src/render/` | SVG marks, the hand-drawn look (`sketch.ts`), themes, text/math HTML, measurement, the model-crop renderer. |
| `src/agent/` | Focus resolution, request builder, layout and placement, run lifecycle. |
| `src/storage/` | IndexedDB, coalesced saves, conflict detection. |
| `src/ui/` | Canvas, floating controls, dialogs, developer panel. |
| `server/` | Loopback bridge, prompts, and the Demo, Claude Agent SDK and Codex providers. |
| `evals/` | Live eval cases, checks, vision judge, report and demo recorder. |
| `tests/` | Unit tests, Playwright specs, probe fixtures. |

## Where classic Ask departs from the brief's defaults

- **"Recent" comes from item stamps**, not a separate edit list, so it survives reload and can't
  mistake undo or redo for a new question.
- **Crops go through an SVG `foreignObject`** with the same markup, CSS and embedded fonts as the
  live board. Verified in Chromium only; Safari is known to block this technique.
- **Undo is linear**, and text always stacks above vector marks.
- **A leader that would cross text is omitted** and the link is kept as a `relatesTo` hint. In the
  Demo walkthrough this happens often, so answers sit beside their target without a drawn line.

More: the build brief is [`docs/BRIEF.md`](docs/BRIEF.md), milestone status is in
[`PROGRESS.md`](PROGRESS.md), and [`VERIFICATION.md`](VERIFICATION.md) records what the original build verified, before the live collaborator existed.

## License

[MIT](LICENSE). The shape recognizer and handwriting font come from Excalidraw; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

---

Built by [Vishruth Shambhat](https://vshamb.dev). More about this one [on my site](https://vshamb.dev/projects/agent-whiteboard).
