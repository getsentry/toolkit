import { stripAnsi } from "../../../../packages/cli/src/lib/formatters/strip-ansi.ts";
export type DetailField = { label: string; value: string; code?: boolean };

export function detailRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function attributeFields(value: unknown): DetailField[] {
  return Object.entries(detailRecord(value)).map(([label, attribute]) => {
    const record = detailRecord(attribute);
    const content = "value" in record ? record["value"] : attribute;
    const serialized = JSON.stringify(content, (_key, nested: unknown) =>
      typeof nested === "string" ? stripAnsi(nested) : nested,
    ) as string | undefined;
    return {
      label,
      // Display only: the JSON tab keeps SDK text exactly as captured.
      value:
        typeof content === "string"
          ? stripAnsi(content)
          : (serialized ?? String(content)),
      code: true,
    };
  });
}

/**
 * Splits attributes the developer set from the ones the SDK adds on its own.
 * `sentry.*` is reserved for SDKs; callers can name other SDK-filled keys.
 */
export function splitSdkAttributes(
  fields: DetailField[],
  extraSdkKeys: readonly string[] = [],
): { user: DetailField[]; sdk: DetailField[] } {
  const user: DetailField[] = [];
  const sdk: DetailField[] = [];
  for (const field of fields) {
    const isSdk =
      field.label.startsWith("sentry.") || extraSdkKeys.includes(field.label);
    (isSdk ? sdk : user).push(field);
  }
  return { user, sdk };
}
