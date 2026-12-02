/**
 * Tests for src/lib/utils.ts
 *
 * Note: Core invariants (charset, idempotency, no leading/trailing/consecutive
 * hyphens) are tested via property-based tests in utils.property.test.ts.
 * These tests focus on specific inputs documented in JSDoc and regression
 * cases for the npm-scope / monorepo path bug (CLI-1XX).
 */

import { afterEach, describe, expect, test } from "vitest";
import {
  countChar,
  getRealUsername,
  isAllDigits,
  parseHttpUrl,
  slugify,
} from "../../src/lib/utils.js";

describe("slugify", () => {
  describe("JSDoc examples (canonical alignment)", () => {
    test('slugify("My Cool App") → "my-cool-app"', () => {
      expect(slugify("My Cool App")).toBe("my-cool-app");
    });

    test('slugify("my-app") → "my-app"', () => {
      expect(slugify("my-app")).toBe("my-app");
    });

    test('slugify("Café Project") → "cafe-project"', () => {
      expect(slugify("Café Project")).toBe("cafe-project");
    });

    test('slugify("my_app") → "my_app"', () => {
      expect(slugify("my_app")).toBe("my_app");
    });
  });

  describe("npm scoped package names", () => {
    // Regression for the t3tools/web monorepo report — silently stripping
    // `/` produced unreadable mashups like `t3toolsweb` instead of a useful
    // `t3tools-web` slug.
    test('slugify("@t3tools/web") → "t3tools-web"', () => {
      expect(slugify("@t3tools/web")).toBe("t3tools-web");
    });

    test('slugify("@scope/pkg") → "scope-pkg"', () => {
      expect(slugify("@scope/pkg")).toBe("scope-pkg");
    });

    test('slugify("@my-org/some-package") → "my-org-some-package"', () => {
      expect(slugify("@my-org/some-package")).toBe("my-org-some-package");
    });
  });

  describe("monorepo path-style names", () => {
    test('slugify("packages/api") → "packages-api"', () => {
      expect(slugify("packages/api")).toBe("packages-api");
    });

    test('slugify("apps/api/web") → "apps-api-web"', () => {
      expect(slugify("apps/api/web")).toBe("apps-api-web");
    });

    test('slugify("apps\\\\api") → "apps-api"', () => {
      expect(slugify("apps\\api")).toBe("apps-api");
    });

    test('slugify("@scope/My App") → "scope-my-app"', () => {
      expect(slugify("@scope/My App")).toBe("scope-my-app");
    });
  });

  describe("edge cases", () => {
    test('slugify("") → ""', () => {
      expect(slugify("")).toBe("");
    });

    test('slugify("///") → ""', () => {
      expect(slugify("///")).toBe("");
    });

    test('slugify("@@@") → ""', () => {
      expect(slugify("@@@")).toBe("");
    });

    test('slugify("@/foo") → "foo"', () => {
      expect(slugify("@/foo")).toBe("foo");
    });

    test('slugify("///foo///") → "foo"', () => {
      expect(slugify("///foo///")).toBe("foo");
    });

    test('slugify("---foo---") → "foo"', () => {
      expect(slugify("---foo---")).toBe("foo");
    });

    test("collapses runs of slashes/spaces/hyphens", () => {
      expect(slugify("foo // bar -- baz")).toBe("foo-bar-baz");
    });
  });
});

describe("countChar", () => {
  test("counts every occurrence", () => {
    expect(countChar("org/project/rule", "/")).toBe(2);
    expect(countChar("//a//", "/")).toBe(4);
  });

  test("returns 0 when the character is absent", () => {
    expect(countChar("rule-name", "/")).toBe(0);
    expect(countChar("", "/")).toBe(0);
  });

  test("returns 0 when the search needle is empty", () => {
    expect(countChar("abc", "")).toBe(0);
    expect(countChar("", "")).toBe(0);
  });
});

describe("isAllDigits", () => {
  test("returns true for pure digits", () => {
    expect(isAllDigits("0")).toBe(true);
    expect(isAllDigits("123456")).toBe(true);
  });

  test("returns false for non-digit strings", () => {
    expect(isAllDigits("PROJECT-ABC")).toBe(false);
    expect(isAllDigits("abc123")).toBe(false);
    expect(isAllDigits("123abc")).toBe(false);
    expect(isAllDigits("")).toBe(false);
    expect(isAllDigits("12.3")).toBe(false);
    expect(isAllDigits("-1")).toBe(false);
    expect(isAllDigits(" 123")).toBe(false);
  });
});

describe("parseHttpUrl", () => {
  test.each([
    "https://github.com/example/app/issues/42",
    "http://tracker.example.com/browse/PROJ-7?view=detail#comments",
  ])("parses %s", (value) => {
    expect(parseHttpUrl(value)?.href).toBe(value);
  });

  test.each([
    "not-a-url",
    "/relative/path",
    "file:///tmp/issue",
    "javascript:alert(1)",
    "https://user:secret@example.com/issue/42",
    "https://token@example.com/issue/42",
  ])("rejects %s", (value) => {
    expect(parseHttpUrl(value)).toBeUndefined();
  });
});

describe("getRealUsername", () => {
  const savedSudoUser = process.env["SUDO_USER"];
  const savedUser = process.env["USER"];
  const savedUsername = process.env["USERNAME"];

  afterEach(() => {
    if (savedSudoUser === undefined) {
      delete process.env["SUDO_USER"];
    } else {
      process.env["SUDO_USER"] = savedSudoUser;
    }
    if (savedUser === undefined) {
      delete process.env["USER"];
    } else {
      process.env["USER"] = savedUser;
    }
    if (savedUsername === undefined) {
      delete process.env["USERNAME"];
    } else {
      process.env["USERNAME"] = savedUsername;
    }
  });

  test("prefers SUDO_USER, then USER, then USERNAME", () => {
    process.env["SUDO_USER"] = "sudo-alice";
    process.env["USER"] = "user-bob";
    process.env["USERNAME"] = "win-carol";
    expect(getRealUsername()).toBe("sudo-alice");

    delete process.env["SUDO_USER"];
    expect(getRealUsername()).toBe("user-bob");

    delete process.env["USER"];
    expect(getRealUsername()).toBe("win-carol");
  });
});
