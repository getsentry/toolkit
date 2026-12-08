export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `values[key]` when `key` is one of the record's own keys, else `undefined`.
 *
 * Use it to look up a key that comes from outside the code, such as a tag
 * key, span op, or error body field, in a plain-object table. A plain
 * `values[key]` also reads `Object.prototype`, so `constructor` or
 * `toString` would return a function.
 */
export function lookupKnownKey<K extends string, V>(
  values: Readonly<Record<K, V>>,
  key: unknown,
): V | undefined {
  return typeof key === "string" && Object.hasOwn(values, key)
    ? values[key as K]
    : undefined;
}

/**
 * `T` with every property that may hold `undefined` made optional instead,
 * so the result fits types that model "unset" as an absent key
 * (`exactOptionalPropertyTypes`).
 */
export type OmitUndefined<T extends object> = {
  [K in keyof T as undefined extends T[K] ? never : K]: T[K];
} & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<
    T[K],
    undefined
  >;
};

/**
 * Copies `value` without the keys whose value is `undefined`.
 *
 * Use it where a caller forwards optional values (for example MCP tool
 * params) to an API that treats an absent key as "unset" and does not accept
 * an explicit `undefined`.
 */
export function omitUndefined<T extends object>(value: T): OmitUndefined<T> {
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) {
      result[key] = entry;
    }
  }
  // Every key left holds a defined value, which is what OmitUndefined<T>
  // describes; TypeScript cannot follow that through Object.entries.
  return result as OmitUndefined<T>;
}
