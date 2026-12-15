// Always return fresh dimensions. Pass invalid extents through to the readers under test.
export function gridSize(width: number, height: number, depth: number) {
  return { width, height, depth };
}

export function cube(side: number) {
  return gridSize(side, side, side);
}
