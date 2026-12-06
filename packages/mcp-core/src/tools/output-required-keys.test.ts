import { describe, expect, it } from "vitest";
import { z } from "zod";
import baseline from "./output-required-keys.json";
import tools from "./index";

/**
 * Clients validate each result against the output schema they cached when
 * they listed tools, often across our deploys. Dropping a key that schema
 * requires fails every call from those clients until they list tools again
 * (getsentry/toolkit#2918). Keep a retired key in the schema with
 * `retiredOutputField()` and emit `null`.
 *
 * `output-required-keys.json` lists the top-level keys each tool's output
 * schema requires. Add a key there when a tool starts requiring it.
 */
function requiredOutputKeys(): Record<string, string[]> {
  return Object.fromEntries(
    Object.values(tools)
      .filter((tool) => tool.outputSchema)
      .map((tool) => {
        const schema = z.toJSONSchema(tool.outputSchema!, {
          io: "output",
          unrepresentable: "any",
        });
        return [tool.name, [...(schema.required ?? [])].sort()];
      })
      .sort(([a], [b]) => (a as string).localeCompare(b as string)),
  );
}

describe("required output keys", () => {
  const current = requiredOutputKeys();
  const listed: Record<string, string[]> = baseline;

  it("keeps every key a client may have cached as required", () => {
    const dropped = Object.entries(listed).flatMap(([tool, keys]) =>
      tool in current
        ? keys
            .filter((key) => !current[tool]?.includes(key))
            .map((key) => `${tool}.${key}`)
        : [],
    );
    expect(
      dropped,
      "Keep these keys required and emit null (retiredOutputField()).",
    ).toEqual([]);
  });

  it("lists every required key in output-required-keys.json", () => {
    const unlisted = Object.entries(current).flatMap(([tool, keys]) =>
      keys
        .filter((key) => !listed[tool]?.includes(key))
        .map((key) => `${tool}.${key}`),
    );
    expect(unlisted, "Add these keys to output-required-keys.json.").toEqual(
      [],
    );
  });
});
