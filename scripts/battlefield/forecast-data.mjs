export const startTick = 92;
export const sliceTicks = 4;
export const sliceCount = 24;

// Ordinary JSON erases signed zero, which participates in the frozen v2 comparisons.
export const pack = (value) => JSON.stringify(value, (_, v) => (Object.is(v, -0) ? '~f64:-0' : v));
export const unpack = (text) => JSON.parse(text, (_, v) => (v === '~f64:-0' ? -0 : v));

export function distribution(values) {
  if (!values.length || !values.every((v) => Number.isFinite(v) && v >= 0))
    throw Error('Invalid timing samples');
  const ordered = [...values].sort((a, b) => a - b);
  const q = (p) => ordered[Math.ceil(p * ordered.length) - 1];
  return { count: ordered.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: ordered.at(-1) };
}
