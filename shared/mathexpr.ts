/**
 * A tiny, safe expression evaluator for plots the model asks for: f(x) only.
 * Numbers, x, pi, e, + - * / ^, parentheses and a fixed set of functions.
 * No property access, no identifiers beyond these, no code execution.
 */
const FNS: Record<string, (v: number) => number> = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
  sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
  exp: Math.exp, log: Math.log, ln: Math.log, log10: Math.log10, log2: Math.log2,
  sqrt: Math.sqrt, abs: Math.abs, floor: Math.floor, ceil: Math.ceil, round: Math.round, sign: Math.sign,
  sigmoid: (v) => 1 / (1 + Math.exp(-v)), relu: (v) => Math.max(0, v),
}
const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E }

type Node =
  | { k: 'n'; v: number }
  | { k: 'x' }
  | { k: 'u'; a: Node }
  | { k: 'b'; op: string; a: Node; b: Node }
  | { k: 'f'; f: (v: number) => number; a: Node }

export class ExprError extends Error {}

export function parseExpr(src: string): (x: number) => number {
  if (src.length > 200) throw new ExprError('too long')
  const toks = src.match(/\d+\.?\d*(?:e[+-]?\d+)?|\.\d+|[A-Za-z_][A-Za-z0-9_]*|\*\*|[-+*/^(),]|\S/g) ?? []
  let i = 0
  const peek = () => toks[i]
  const take = (t?: string) => {
    const v = toks[i++]
    if (t !== undefined && v !== t) throw new ExprError(`expected ${t}`)
    return v
  }
  // expr := term (('+'|'-') term)* ; term := unary (('*'|'/') unary | implicit)* ; unary := '-' unary | pow ; pow := atom ('^' unary)?
  const expr = (): Node => {
    let a = term()
    while (peek() === '+' || peek() === '-') { const op = take()!; a = { k: 'b', op, a, b: term() } }
    return a
  }
  const startsAtom = (t: string | undefined) => !!t && (/^[\d.]/.test(t) || /^[A-Za-z_]/.test(t) || t === '(')
  const term = (): Node => {
    let a = unary()
    for (;;) {
      if (peek() === '*' || peek() === '/') { const op = take()!; a = { k: 'b', op, a, b: unary() } }
      else if (startsAtom(peek())) a = { k: 'b', op: '*', a, b: unary() } // 2x, 3sin(x)
      else return a
    }
  }
  const unary = (): Node => {
    if (peek() === '-') { take(); return { k: 'u', a: unary() } }
    if (peek() === '+') { take(); return unary() }
    return pow()
  }
  const pow = (): Node => {
    const a = atom()
    if (peek() === '^' || peek() === '**') { take(); return { k: 'b', op: '^', a, b: unary() } }
    return a
  }
  const atom = (): Node => {
    const t = take()
    if (t === undefined) throw new ExprError('unexpected end')
    if (/^[\d.]/.test(t)) {
      const v = Number(t)
      if (!Number.isFinite(v)) throw new ExprError('bad number')
      return { k: 'n', v }
    }
    if (t === '(') { const a = expr(); take(')'); return a }
    const name = t.toLowerCase()
    if (name === 'x') return { k: 'x' }
    if (name in CONSTS) return { k: 'n', v: CONSTS[name]! }
    if (name in FNS) { take('('); const a = expr(); take(')'); return { k: 'f', f: FNS[name]!, a } }
    throw new ExprError(`unknown ${t}`)
  }
  const tree = expr()
  if (i !== toks.length) throw new ExprError('trailing input')
  const ev = (n: Node, x: number): number => {
    switch (n.k) {
      case 'n': return n.v
      case 'x': return x
      case 'u': return -ev(n.a, x)
      case 'f': return n.f(ev(n.a, x))
      case 'b': {
        const a = ev(n.a, x), b = ev(n.b, x)
        return n.op === '+' ? a + b : n.op === '-' ? a - b : n.op === '*' ? a * b : n.op === '/' ? a / b : a ** b
      }
    }
  }
  return (x) => ev(tree, x)
}
