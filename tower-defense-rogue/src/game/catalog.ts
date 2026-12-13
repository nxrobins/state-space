/** Build each catalog once. Keep author order because seeded draws index these records. */
export function mapCatalog<K extends string, Row, Entry>(
  rows: Record<K, Row>,
  define: (key: K, row: Row) => Entry,
): Record<K, Entry> {
  const entries = {} as Record<K, Entry>;
  for (const key of Object.keys(rows) as K[]) entries[key] = define(key, rows[key]);
  return entries;
}

export function withIds<K extends string, Row extends object>(rows: Record<K, Row>) {
  return mapCatalog(rows, (id, row) => ({ id, ...row }));
}

export type Label = [name: string, description: string];
