/**
 * Turns a few corner points into the kind of stroke a hand makes: many closely spaced points
 * with a slight wobble. A ruler-straight synthetic stroke is not what the board ever receives
 * from a person, and the board treats it differently (it collapses to its corners).
 */
export function hand(corners, spacing = 5, wobble = 1.1) {
  const out = []
  let k = 0
  for (let i = 0; i < corners.length - 1; i++) {
    const [ax, ay] = corners[i], [bx, by] = corners[i + 1]
    const len = Math.hypot(bx - ax, by - ay)
    const n = Math.max(1, Math.round(len / spacing))
    const nx = len ? -(by - ay) / len : 0, ny = len ? (bx - ax) / len : 0
    for (let j = i ? 1 : 0; j <= n; j++, k++) {
      const t = j / n
      // Deterministic, so a case draws the same stroke every run. No wobble right at the corners.
      const w = wobble * Math.sin(k * 0.9) * Math.sin(k * 0.23 + 1) * Math.min(1, 4 * t * (1 - t) + 0.2)
      out.push([ax + (bx - ax) * t + nx * w, ay + (by - ay) * t + ny * w])
    }
  }
  return out
}
