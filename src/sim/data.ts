// Editable data files (DOPPLER SHIFT/data/*.json): blueprints, component sets and names live
// there so they can be changed without touching code. Vite and Vitest import JSON directly; the
// dev server reloads on save, a production build bakes the files in.
//
// JSON has no types, so every file is checked when it loads: a misspelt field, a missing one or
// a number written as text fails at once with the file and the path, not as a NaN mid-game.

/** Throw a data error naming the file and the path. */
export function dataError(file: string, path: string, message: string): never {
  throw new Error(`data/${file}: ${path}: ${message}`);
}

/** Catalogue definitions are shared by all hulls. Only installed state may change at runtime. */
export function freezeData<T extends object>(definition: T): T {
  if (Object.isFrozen(definition)) return definition;
  for (const value of Object.values(definition)) {
    if (value !== null && typeof value === 'object') freezeData(value);
  }
  return Object.freeze(definition);
}

function kind(value: unknown): string {
  if (Array.isArray(value)) return 'array';
  if (value === null) return 'null';
  return typeof value;
}

/**
 * Every entry of a record has the shape of `reference`: the same fields, each of the same type,
 * nested objects alike. Optional fields (`optional`) may be missing; `note` is free text anywhere.
 */
export function checkShape(file: string, record: Readonly<Record<string, unknown>>, reference: unknown, optional: readonly string[] = []): void {
  const walk = (value: unknown, model: unknown, path: string): void => {
    if (kind(value) !== kind(model)) dataError(file, path, `expected ${kind(model)}, found ${kind(value)}`);
    if (kind(model) !== 'object') return;
    const v = value as Record<string, unknown>;
    const m = model as Record<string, unknown>;
    for (const key of Object.keys(m)) {
      if (key === 'note') continue;
      if (!(key in v)) {
        if (optional.includes(key)) continue;
        dataError(file, `${path}.${key}`, 'missing');
      }
      // Open maps (a loadout, a set of names) may differ in keys; only fixed records are walked.
      if (!optional.includes(key)) walk(v[key], m[key], `${path}.${key}`);
    }
    for (const key of Object.keys(v)) {
      if (key !== 'note' && !(key in m) && !optional.includes(key)) dataError(file, `${path}.${key}`, 'unknown field');
    }
  };
  for (const [name, entry] of Object.entries(record)) walk(entry, reference, name);
}

/** A data file's entries with their keys as ids: in the files the key is the only id. */
export function withIds<K extends string, T extends object>(record: Readonly<Record<K, T>>): Record<K, T & { id: string }> {
  return Object.fromEntries(Object.entries(record).map(([id, entry]) => [id, { ...(entry as T), id }])) as Record<K, T & { id: string }>;
}

/** `value` is one of `allowed`. */
export function checkOneOf<T extends string>(file: string, path: string, value: string, allowed: readonly T[]): T {
  if (!(allowed as readonly string[]).includes(value)) dataError(file, path, `"${value}" is not one of ${allowed.join(', ')}`);
  return value as T;
}
