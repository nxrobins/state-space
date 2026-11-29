/** Validated, immutable catalogs. Custom registries use the same SHA-256 identity as Python. */
import { DEFAULT_CATALOG, MATERIAL_CATALOG_HASH, MAT_SMOKE } from './generated/materials.js';
import { checkedInteger } from './validation.js';

export interface MaterialDefinition {
  id: number;
  name: string;
  default_thermal: number;
  color: string;
  properties: Record<string, number>;
}
export type MaterialCatalog = Omit<typeof DEFAULT_CATALOG, 'materials'> & {
  materials: MaterialDefinition[];
};
export interface MaterialRegistry {
  readonly hash: string;
  readonly materialIds: readonly number[];
  has(material: number): boolean;
  material(material: number): Readonly<Omit<MaterialDefinition, 'properties'>> & {
    readonly properties: Readonly<Record<string, number>>;
  };
  toCatalog(): MaterialCatalog;
  coldTable(): Uint32Array;
  extend(materials: MaterialDefinition[]): Promise<MaterialRegistry>;
}

const sameKeys = (value: unknown, keys: string[], label: string): void => {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(value, key))
  ) {
    throw new Error(`${label} has missing or unexpected fields.`);
  }
};
const integer = (value: unknown, min: number, max: number, label: string): void => {
  if (typeof value !== 'number') throw new Error(`${label} must be a number.`);
  checkedInteger(value, min, max, label);
};

/** Stable JSON: object keys sorted, material records sorted by ID, all numbers exact integers. */
export function canonicalCatalog(catalog: MaterialCatalog): string {
  const stable = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
    if (value && typeof value === 'object') {
      return `{${Object.keys(value)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`)
        .join(',')}}`;
    }
    return JSON.stringify(value);
  };
  return stable({ ...catalog, materials: [...catalog.materials].sort((a, b) => a.id - b.id) });
}

export function validateCatalog(value: unknown): asserts value is MaterialCatalog {
  sameKeys(value, Object.keys(DEFAULT_CATALOG), 'Catalog');
  const catalog = value as MaterialCatalog;
  integer(catalog.schema_version, 4, 4, 'schema_version');
  integer(catalog.capacity, 256, 256, 'capacity');
  integer(catalog.cold_stride, 24, 24, 'cold_stride');
  sameKeys(
    catalog.structure_fields,
    Object.keys(DEFAULT_CATALOG.structure_fields),
    'structure_fields',
  );
  for (const [name, expected] of Object.entries(DEFAULT_CATALOG.structure_fields)) {
    const field = catalog.structure_fields[name as keyof typeof catalog.structure_fields];
    sameKeys(field, ['shift', 'bits'], `structure_fields.${name}`);
    integer(field.shift, expected.shift, expected.shift, `${name}.shift`);
    integer(field.bits, expected.bits, expected.bits, `${name}.bits`);
  }
  sameKeys(catalog.bit_fields, Object.keys(DEFAULT_CATALOG.bit_fields), 'bit_fields');
  for (const [name, expected] of Object.entries(DEFAULT_CATALOG.bit_fields)) {
    const field = catalog.bit_fields[name as keyof typeof catalog.bit_fields];
    sameKeys(field, ['shift', 'bits', 'signed'], `bit_fields.${name}`);
    if (
      field.shift !== expected.shift ||
      field.bits !== expected.bits ||
      field.signed !== expected.signed
    )
      throw new Error('Packed layout requires a new schema version.');
  }
  for (const [label, table] of [
    ['phases', catalog.phases],
    ['flags', catalog.flags],
  ] as const) {
    if (!table || typeof table !== 'object' || Array.isArray(table))
      throw new Error(`Invalid ${label}.`);
    const values = new Set<number>();
    for (const [name, id] of Object.entries(table)) {
      if (!/^[A-Z][A-Z_0-9]*$/.test(name)) throw new Error(`Invalid ${label} symbol.`);
      integer(id, label === 'phases' ? 0 : 1, 15, name);
      if (values.has(id) || (label === 'flags' && (id & (id - 1)) !== 0))
        throw new Error(`Invalid ${label} value.`);
      values.add(id);
    }
    for (const [name, id] of Object.entries(DEFAULT_CATALOG[label])) {
      if ((table as Record<string, number>)[name] !== id)
        throw new Error(`Changing existing ${label} requires a new schema version.`);
    }
    if (
      label === 'flags' &&
      Object.keys(table).length !== Object.keys(DEFAULT_CATALOG.flags).length
    )
      throw new Error('Invalid flags.');
  }
  if (
    !Array.isArray(catalog.cold_fields) ||
    catalog.cold_fields.length !== DEFAULT_CATALOG.cold_fields.length ||
    Array.from(catalog.cold_fields).some((name, i) => name !== DEFAULT_CATALOG.cold_fields[i])
  )
    throw new Error('Cold table offsets require a new schema version.');
  if (!Array.isArray(catalog.materials) || !catalog.materials.length)
    throw new Error('materials must be a nonempty array.');
  const records = new Map<number, MaterialDefinition>(),
    names = new Set<string>();
  for (const record of catalog.materials) {
    sameKeys(record, ['id', 'name', 'default_thermal', 'color', 'properties'], 'Material');
    integer(record.id, 0, 255, 'material.id');
    if (typeof record.name !== 'string' || !/^[a-z][a-z_0-9]*$/.test(record.name))
      throw new Error('Invalid material name.');
    if (records.has(record.id) || names.has(record.name))
      throw new Error('Duplicate material ID or name.');
    if (typeof record.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(record.color))
      throw new Error('Invalid material color.');
    integer(record.default_thermal, 0, 255, 'default_thermal');
    sameKeys(record.properties, catalog.cold_fields, 'Material properties');
    for (const [name, property] of Object.entries(record.properties))
      integer(property, 0, name === 'optical' ? 0xffffffff : 255, name);
    if (!(Object.values(catalog.phases) as number[]).includes(record.properties.default_phase))
      throw new Error('Undefined default phase.');
    if (![0, 1].includes(record.properties.oxidizer)) throw new Error('oxidizer must be 0 or 1.');
    if (record.properties.softening && !record.properties.cohesion)
      throw new Error('Softening requires nonzero cohesion.');
    records.set(record.id, record);
    names.add(record.name);
  }
  for (const builtin of DEFAULT_CATALOG.materials) {
    if (records.get(builtin.id)?.name !== builtin.name)
      throw new Error('Changing existing material IDs requires a new schema version.');
  }
  const up = (p: Record<string, number>): [number, number] => [
    p.boils_into || p.melts_into,
    p.boils_into ? p.boil_point : p.melt_point,
  ];
  const down = (p: Record<string, number>): [number, number] => [
    p.freezes_into || p.condenses_into,
    p.freezes_into ? p.freeze_point : p.condense_point,
  ];
  for (const record of records.values()) {
    const p = record.properties;
    for (const name of [
      'melts_into',
      'boils_into',
      'freezes_into',
      'condenses_into',
      'burns_into',
      'smoke_product',
    ]) {
      if (!records.has(p[name])) throw new Error(`Undefined target ${record.name}.${name}.`);
    }
    for (const [threshold, target] of [
      ['melt_point', 'melts_into'],
      ['boil_point', 'boils_into'],
      ['freeze_point', 'freezes_into'],
      ['condense_point', 'condenses_into'],
    ]) {
      if (p[target] && !p[threshold]) throw new Error('Transition target requires a threshold.');
    }
    if ((p.melts_into && p.boils_into) || (p.freezes_into && p.condenses_into))
      throw new Error('Only one upward and downward phase interval is supported.');
    if (p.fuel_energy && (!p.flash_point || !p.burns_into || !p.smoke_product))
      throw new Error('Incomplete combustion definition.');
    if (p.oxidizer && (p.fuel_energy || p.phase_energy))
      throw new Error('Oxidizer must have zero chemical and phase offsets.');
    const upward = up(p),
      downward = down(p);
    if (upward[0] && downward[0] && downward[1] >= upward[1])
      throw new Error('Material phase intervals overlap.');
    for (const [transition, direction] of [
      [upward, 1],
      [downward, -1],
    ] as const) {
      const [id, threshold] = transition;
      if (!id) continue;
      const target = records.get(id)!.properties;
      const difference = target.phase_energy - p.phase_energy;
      if (difference * direction <= 0) throw new Error('Phase energy must change monotonically.');
      if (direction > 0 && difference !== p[p.boils_into ? 'latent_heat_boil' : 'latent_heat_melt'])
        throw new Error('Declared latent heat must equal the phase energy difference.');
      if (target.fuel_energy !== p.fuel_energy || target.oxidizer !== p.oxidizer)
        throw new Error('Phase changes must preserve chemical and oxidizer identity.');
      const reverse = direction > 0 ? down(target) : up(target);
      if (
        reverse[0] &&
        (reverse[0] !== record.id ||
          (direction > 0 ? reverse[1] >= threshold : threshold >= reverse[1]))
      ) {
        throw new Error('Reverse phase edges require original identity and positive hysteresis.');
      }
    }
    if (p.fuel_energy) {
      for (const id of [p.burns_into, p.smoke_product]) {
        const product = records.get(id)!.properties;
        if (product.fuel_energy || product.oxidizer || product.phase_energy)
          throw new Error('Combustion products must be inert with zero phase offset.');
      }
    }
  }
  // Fire that goes out becomes smoke and keeps its energy, whichever products the fuels
  // declare. That built-in edge needs the same inert target as a declared product; otherwise
  // the first extinction leaves a cell below its chemical energy and no later step commits.
  const smoke = records.get(MAT_SMOKE)!.properties;
  if (smoke.fuel_energy || smoke.oxidizer || smoke.phase_energy)
    throw new Error('Fire extinction requires inert smoke with zero phase offset.');
}

const registries = new WeakSet<object>();
class ValidatedRegistry implements MaterialRegistry {
  readonly hash: string;
  readonly materialIds: readonly number[];
  #catalog: MaterialCatalog;
  #records: Map<number, MaterialDefinition>;
  #cold: Uint32Array;
  constructor(catalog: MaterialCatalog, hash: string) {
    this.hash = hash;
    this.#catalog = catalog;
    this.#records = new Map(catalog.materials.map((record) => [record.id, record]));
    this.materialIds = Object.freeze([...this.#records.keys()].sort((a, b) => a - b));
    this.#cold = new Uint32Array(catalog.capacity * catalog.cold_stride);
    for (const record of catalog.materials) {
      this.#cold.set(
        catalog.cold_fields.map((name) => record.properties[name]),
        record.id * catalog.cold_stride,
      );
      Object.freeze(record.properties);
      Object.freeze(record);
    }
    registries.add(this);
    Object.freeze(this);
  }
  has(material: number): boolean {
    return this.#records.has(material);
  }
  material(material: number): ReturnType<MaterialRegistry['material']> {
    integer(material, 0, 255, 'material');
    const record = this.#records.get(material);
    if (!record) throw new Error(`Undefined material: ${material}`);
    return record;
  }
  toCatalog(): MaterialCatalog {
    return structuredClone(this.#catalog);
  }
  coldTable(): Uint32Array {
    return this.#cold.slice();
  }
  extend(materials: MaterialDefinition[]): Promise<MaterialRegistry> {
    return createMaterialRegistry({
      ...this.toCatalog(),
      materials: [...this.toCatalog().materials, ...materials],
    });
  }
}

export function requireRegistry(registry: MaterialRegistry): void {
  if (!registries.has(registry)) throw new Error('A validated MaterialRegistry is required.');
}

const builtin = structuredClone(DEFAULT_CATALOG);
validateCatalog(builtin);
export const DEFAULT_REGISTRY: MaterialRegistry = new ValidatedRegistry(
  builtin,
  MATERIAL_CATALOG_HASH,
);

export async function createMaterialRegistry(value: unknown): Promise<MaterialRegistry> {
  // Clone before the asynchronous digest so caller mutations cannot race validation/hash.
  const catalog = structuredClone(value);
  validateCatalog(catalog);
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(canonicalCatalog(catalog)),
  );
  const hash = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  return new ValidatedRegistry(catalog, hash);
}
