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
  extractDocFields,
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

  test("lists the item fields of arrays of objects, through wrappers", () => {
    const [field] = extractDocFields(
      object({
        activity: pipe(
          optional(
            nullable(
              array(
                object({
                  type: pipe(string(), description("Activity type")),
                  commits: array(object({ id: string() })),
                  tags: array(string()),
                }),
              ),
            ),
          ),
          description("Entries"),
        ),
      }),
    );
    expect(field).toEqual({
      name: "activity",
      type: "array | null",
      description: "Entries",
      optional: true,
      items: [
        {
          name: "type",
          type: "string",
          description: "Activity type",
          optional: false,
        },
        {
          name: "commits",
          type: "array",
          description: undefined,
          optional: false,
          items: [
            {
              name: "id",
              type: "string",
              description: undefined,
              optional: false,
            },
          ],
        },
        {
          name: "tags",
          type: "array",
          description: undefined,
          optional: false,
        },
      ],
    });
  });

  test("leaves item fields out of the fields the CLI ships", () => {
    const [field] = extractSchemaFields(
      object({ activity: array(object({ type: string() })) }),
    );
    expect(field).not.toHaveProperty("items");
  });

  test("merges the item fields of union members once per name", () => {
    const [field] = extractDocFields(
      object({
        widgets: array(
          union([
            object({ id: string(), title: string() }),
            object({ id: string(), query: string() }),
          ]),
        ),
      }),
    );
    expect(field?.items?.map((item) => item.name)).toEqual([
      "id",
      "title",
      "query",
    ]);
  });

  test("lists the item fields of a union of arrays", () => {
    // `release create`'s `projects`: full projects, or `{ slug }` with --dry-run
    const [field] = extractDocFields(
      object({
        projects: optional(
          pipe(
            union([
              array(object({ id: string(), slug: string() })),
              array(object({ slug: string() })),
            ]),
            description("Projects"),
          ),
        ),
      }),
    );
    expect(field?.items?.map((item) => item.name)).toEqual(["id", "slug"]);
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
