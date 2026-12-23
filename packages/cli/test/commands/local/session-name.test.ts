import { describe, expect, test } from "vitest";
import {
  defaultSessionName,
  parseSessionName,
} from "../../../src/commands/local/session-name.js";
import { parseOrgProjectArg } from "../../../src/lib/arg-parsing.js";

describe("session names", () => {
  test("look like slugs, so @local/<session> reads each one", () => {
    for (const name of ["web", "my-app", "my_app", "MyApp", "api.v2", "2"]) {
      expect(parseSessionName(name)).toBe(name);
      expect(parseOrgProjectArg(`@local/${name}`)).toEqual({
        type: "explicit",
        org: "@local",
        project: name,
      });
    }
  });

  test("with other characters fail and suggest a slug", () => {
    for (const [name, slug] of [
      ["my app", "my-app"],
      ["packages/api", "packages-api"],
      ["Café", "cafe"],
      ["@latest", "latest"],
      ["-web", "web"],
    ] as const) {
      expect(() => parseSessionName(name), name).toThrow(
        `Invalid session name '${name}'.`,
      );
      expect(() => parseSessionName(name), name).toThrow(`such as '${slug}'`);
    }
    for (const name of ["", ".", "..", "日本"]) {
      expect(() => parseSessionName(name), name).toThrow(/underscore\.$/);
    }
  });

  test("default to the directory's, as a slug when it isn't a valid name", () => {
    expect(defaultSessionName("/code/Next.js")).toBe("Next.js");
    expect(defaultSessionName("/code/My App")).toBe("my-app");
    expect(defaultSessionName("/code/日本")).toBe("session");
    expect(defaultSessionName("/")).toBe("session");
  });
});
