import type { StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import type { z } from "zod";
import type { ToolOutputSchema } from "../../tools/types";

type JsonSchemaOverride = NonNullable<z.core.ToJSONSchemaParams["override"]>;

const openValues: JsonSchemaOverride = ({ zodSchema, jsonSchema }) => {
  const { type } = zodSchema._zod.def;
  if (type === "object" && jsonSchema.additionalProperties === false) {
    delete jsonSchema.additionalProperties;
  }
  // Known values stay listed as examples, which validators ignore.
  if (type === "enum" && jsonSchema.enum) {
    jsonSchema.examples = jsonSchema.enum;
    delete jsonSchema.enum;
  }
  // With open enums, two arms of a discriminated union can both match.
  if (type === "union" && jsonSchema.oneOf) {
    jsonSchema.anyOf = jsonSchema.oneOf;
    delete jsonSchema.oneOf;
  }
};

/**
 * Wraps a tool's output schema so `tools/list` advertises open objects and
 * enums.
 *
 * Zod lists every `z.object` in an output schema with
 * `additionalProperties: false`, and every `z.enum` with its values. SDK
 * clients validate each result against the schema they cached when they
 * listed tools, so an output field or enum value added in a later deploy
 * fails every call from a client that still holds the older list
 * (getsentry/toolkit#2293). Without those keywords, adding a field or an enum
 * value is backward compatible, and the listed schema still catches missing
 * or mistyped fields. Server-side validation stays with the Zod schema.
 */
export function openOutputSchema(
  schema: ToolOutputSchema,
): StandardSchemaWithJSON {
  const standard = schema["~standard"];
  return {
    "~standard": {
      ...standard,
      jsonSchema: {
        input: standard.jsonSchema.input,
        output: (options) =>
          standard.jsonSchema.output({
            ...options,
            libraryOptions: {
              ...options.libraryOptions,
              override: openValues,
            },
          }),
      },
    },
  };
}
