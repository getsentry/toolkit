import {
  array,
  description,
  literal,
  nullable,
  number,
  object,
  optional,
  pipe,
  record,
  strictObject,
  string,
  union,
  unknown,
  variant,
} from "valibot";
import { describe, expect, test } from "vitest";
import {
  extractSchemaFieldPaths,
  extractSchemaFields,
} from "../../script/lib/output-schema-fields.js";

describe("extractSchemaFields", () => {
  // `@sentry/api` 1.19.0+ wraps each described field as
  // `optional(pipe(schema, description(...)))`, keeping the OpenAPI
  // description's line breaks.
  const apiField = optional(
    pipe(
      object({ content: string() }),
      description("First line.\n\nSecond   paragraph\nwraps."),
    ),
  );

  test("collapses a multi-line API description to one line", () => {
    const [field] = extractSchemaFields(object({ formatted: apiField }));
    expect(field).toEqual({
      name: "formatted",
      type: "object",
      description: "First line. Second paragraph wraps.",
      optional: true,
    });
  });

  test("reports strict objects as objects", () => {
    // `@sentry/api` 1.52.0 emits `strictObject` for objects whose spec sets
    // `additionalProperties: false`, often as one member of a union.
    const [field] = extractSchemaFields(
      object({
        config: union([
          record(string(), unknown()),
          strictObject({ frequency: optional(string()) }),
        ]),
      }),
    );
    expect(field?.type).toBe("object");
  });

  test("prefers a description the CLI adds over the API's", () => {
    const [field] = extractSchemaFields(
      object({ formatted: pipe(apiField, description("CLI description")) }),
    );
    expect(field?.description).toBe("CLI description");
  });

  test("merges the fields of a variant's members, such as stream records", () => {
    const fields = extractSchemaFields(
      variant("type", [
        object({
          type: pipe(literal("log"), description("Record type")),
          message: string(),
        }),
        object({
          type: literal("result"),
          message: optional(pipe(number(), description("Exit code"))),
          files: array(string()),
        }),
      ]),
    );
    expect(fields).toEqual([
      {
        name: "type",
        type: "string",
        description: "Record type",
        optional: false,
      },
      {
        name: "message",
        type: "string | number",
        description: "Exit code",
        optional: true,
      },
      { name: "files", type: "array", description: undefined, optional: true },
    ]);
  });
});

describe("extractSchemaFieldPaths", () => {
  test("lists nested fields in dot notation, through wrappers and arrays", () => {
    const schema = object({
      id: string(),
      metadata: optional(nullable(object({ title: string() }))),
      tags: array(object({ key: string(), value: string() })),
    });

    expect(extractSchemaFieldPaths(schema)).toEqual([
      "id",
      "metadata",
      "metadata.title",
      "tags",
      "tags.key",
      "tags.value",
    ]);
  });

  test("returns nothing for a schema that is not an object", () => {
    expect(extractSchemaFieldPaths(string())).toEqual([]);
  });
});
