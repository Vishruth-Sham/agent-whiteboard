/**
 * Eval cases for the live collaborator. Each case is one or more turns on a fresh board.
 *
 * turn: { said, voice?, draw? }   draw = strokes the "person" makes with the pen first (screen points)
 * expect (all optional, checked against the LAST turn unless noted):
 *   ops        { kind: [min, max] }   how many actions of a kind the model used
 *   anyOf      [kind, ...]            at least one action of one of these kinds
 *   maxOps     number                 an answer that should be short
 *   text       [regex, ...]           each must match some text written on the board (any turn) or spoken
 *   say        true                   the answer should be spoken, with little or nothing drawn
 *   noFrame    true                   must work in place, not start a separate picture
 *   near       'person'               new marks must land on or beside what the person drew
 *   keeps      true                   earlier marks must survive the last turn (count may not drop)
 * More turn options: point: [x, y] moves the person's cursor there before asking;
 * interruptAfterMs: the NEXT turn is spoken that long after this one starts, talking over it.
 */
const tri = [[[420, 520], [560, 280], [700, 520], [420, 520]]]
const circle = [Array.from({ length: 41 }, (_, i) => [600 + 130 * Math.cos((i / 40) * 2 * Math.PI), 430 + 130 * Math.sin((i / 40) * 2 * Math.PI)])]

export const CASES = [
  // Things: should be sketched with strokes, not boxes.
  { id: 'sketch-house', cat: 'sketch', turns: [{ said: 'draw a house with a garden' }], expect: { ops: { svg: [6, 80], box: [0, 2] } } },
  { id: 'sketch-bicycle', cat: 'sketch', turns: [{ said: 'draw a bicycle' }], expect: { ops: { svg: [5, 80], box: [0, 0] } } },
  { id: 'sketch-heart', cat: 'sketch', turns: [{ said: 'sketch the human heart and label the four chambers' }], expect: { ops: { svg: [4, 80] }, text: [/atrium/i, /ventricle/i] } },
  { id: 'sketch-solar', cat: 'sketch', turns: [{ said: 'draw the solar system, sun on the left' }], expect: { text: [/earth/i, /jupiter/i] } },

  // Processes and structures: boxes and arrows.
  { id: 'flow-checkout', cat: 'diagram', turns: [{ said: 'user flow for an ecommerce checkout' }], expect: { ops: { box: [4, 12], arrow: [3, 14] } } },
  { id: 'flow-oauth', cat: 'diagram', turns: [{ said: 'how does OAuth login with Google work? show me' }], expect: { ops: { arrow: [3, 16] }, text: [/token/i] } },
  { id: 'org-chart', cat: 'diagram', turns: [{ said: 'org chart for a 10 person startup' }], expect: { ops: { box: [4, 12] }, anyOf: ['arrow', 'svg'] } },
  { id: 'explain-dns', cat: 'diagram', turns: [{ said: 'explain how DNS works' }], expect: { anyOf: ['arrow'], text: [/resolver/i] } },

  // Grids, lists and numbers.
  { id: 'table-compare', cat: 'structure', turns: [{ said: 'compare React and Vue' }], expect: { ops: { table: [1, 1] } } },
  { id: 'list-proscons', cat: 'structure', turns: [{ said: 'pros and cons of remote work' }], expect: { text: [/pros/i, /cons/i], maxOps: 14 } },
  { id: 'chart-bars', cat: 'data', turns: [{ said: 'bar chart: Q1 120, Q2 180, Q3 90, Q4 240' }], expect: { ops: { box: [4, 6] }, text: [/Q1/, /Q4/, /240/] } },
  { id: 'plot-fn', cat: 'data', turns: [{ said: 'plot sin(x)/x from -15 to 15' }], expect: { ops: { plot: [1, 1] } } },

  // Screens.
  { id: 'ui-analytics', cat: 'ui', turns: [{ said: 'design analytics UI screens' }], expect: { ops: { box: [3, 40] } } },
  { id: 'ui-login', cat: 'ui', turns: [{ said: 'wireframe a mobile login screen' }], expect: { ops: { box: [3, 14] }, text: [/password/i] } },
  { id: 'ui-landing', cat: 'ui', turns: [{ said: 'sketch a landing page for a coffee shop' }], expect: { ops: { box: [2, 20] } } },

  // Quick questions: a person would just say it, or write one line.
  { id: 'qa-prime', cat: 'qa', turns: [{ said: 'is 91 prime?', voice: true }], expect: { say: true, maxOps: 3, text: [/7|13|no\b/i] } },
  { id: 'qa-derivative', cat: 'qa', turns: [{ said: "what's the derivative of x^3 sin(x)?" }], expect: { maxOps: 5, text: [/cos/] } },

  // Follow-ups: change what is there, in place.
  { id: 'edit-pipeline', cat: 'followup', turns: [{ said: 'draw a pipeline: Build, Test, Release' }, { said: 'make Test red and add a Deploy step after Release' }], expect: { ops: { style: [1, 3], box: [1, 1], arrow: [1, 1], frame: [0, 0] }, noFrame: true, keeps: true, text: [/deploy/i] } },
  { id: 'edit-rename', cat: 'followup', turns: [{ said: 'draw the water cycle' }, { said: 'rename precipitation to rain and delete the sun' }], expect: { anyOf: ['edit', 'delete'], ops: { frame: [0, 0] }, noFrame: true, maxOps: 12 } },
  { id: 'add-beside', cat: 'followup', turns: [{ said: 'draw a cat' }, { said: 'now draw a dog next to it' }], expect: { ops: { svg: [4, 80] }, keeps: true } },

  // The person draws by hand first: the collaborator has to see it and work on it.
  { id: 'ink-triangle', cat: 'handwriting', turns: [{ draw: tri, said: 'label the corners of my triangle A, B and C', voice: true }], expect: { text: [/^A$/, /^B$/, /^C$/], near: 'person', noFrame: true, maxOps: 6 } },
  { id: 'ink-smiley', cat: 'handwriting', turns: [{ draw: circle, said: 'turn my circle into a smiley face', voice: true }], expect: { ops: { box: [0, 0] }, near: 'person', noFrame: true, maxOps: 8 } },

  // Things only someone at the same board can do.
  { id: 'collab-your-turn', cat: 'collab', turns: [{ said: 'draw a box that says Client on the left and a box that says Server far to the right' }, { said: '' }], expect: { noFrame: true, keeps: true, maxOps: 8 } },
  { id: 'collab-point', cat: 'collab', turns: [{ said: 'draw a pipeline: Build, Test, Release' }, { point: [1100, 700], said: 'write "ship on Fridays" right here', voice: true }], expect: { noFrame: true, text: [/ship on fridays/i], maxOps: 2, near: 'pointer' } },
  { id: 'collab-interrupt', cat: 'collab', turns: [{ said: 'draw a detailed city skyline at night', interruptAfterMs: 7000 }, { said: 'stop, just write "hello" under what you drew', voice: true }], expect: { text: [/hello/i], maxOps: 3, interrupted: true } },
]
