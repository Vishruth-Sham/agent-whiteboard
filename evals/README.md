# Evals for the live collaborator

These run the real app with the real model, so they need `npm run dev` running with the Codex
provider (`BOARD_PROVIDER=codex`) and a Codex CLI login. No API key is used.

```bash
node evals/run.mjs --out evals/results/today     # about 8 minutes for all 25 cases
node evals/judge.mjs evals/results/today         # vision judge, about 2 minutes
node evals/report.mjs evals/results/today        # report.md, summary.json, gallery.png, scores.svg
node evals/demo.mjs                              # re-records docs/showcase/demo.gif
```

`--only id,id` or `--cat sketch,ui` runs part of the set, and re-running into an existing folder
replaces only those cases.

## What is measured

Each case in [`cases.mjs`](cases.mjs) is one or more turns on a fresh board. Some start with the
"person" drawing by hand, pointing somewhere, or talking over the collaborator.

| Layer | What it catches | Where |
|---|---|---|
| Expectations | The wrong kind of answer: a table where arrows were needed, a new picture where an edit was asked for, a written answer to a spoken yes/no, marks far from what the person drew | `checks.mjs`, from the action stream |
| Layout checks | Text over text, a line or arrow through a word, text spilling out of its box, boxes colliding. Measured from where things really are on the board, not from the picture | `checks.mjs`, from `window.__wb.layout()` |
| Vision judge | Form, layout, legibility, faithfulness and craft, 1 to 5 each, plus named defects and keep-or-redo. A stronger model than the one that drew, with a clean Codex profile, sees only the rubric, the request and the screenshot | `judge.mjs` |
| Cost and speed | Time to the first mark, time for the whole turn, input, cached and output tokens as the provider counted them | the `done` event of `/api/live` |

A case passes when the turn completed, every expectation held and the judge would keep the result.

## Reading the results honestly

- The model is not deterministic. Expect a case or two to move between runs.
- The judge is a model too. Its named defects are more useful than its numbers: read them.
- Hand-drawn input is synthesized ([`hand.mjs`](hand.mjs)) with a slight wobble, because the board
  treats a ruler-straight stroke differently from anything a person draws.
- Speech is tested from the recognized text onward. No microphone is involved.
