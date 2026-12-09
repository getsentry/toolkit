/**
 * Property tests for picking the linked projects that own a monorepo path.
 */

import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { pickProjectsForPath } from "../../../src/lib/api/repositories.js";

const segment = fc.constantFrom("packages", "web", "api", "shared", "src");
const dirPath = fc
  .array(segment, { maxLength: 3 })
  .map((parts) => parts.map((p) => `${p}/`).join(""));
const project = fc.record({
  slug: fc.string(),
  sourceRoots: fc.option(fc.array(dirPath, { maxLength: 3 }), {
    nil: undefined,
  }),
});

describe("pickProjectsForPath", () => {
  test("keeps a non-empty subsequence of the projects", () => {
    fc.assert(
      fc.property(
        fc.array(project, { minLength: 1 }),
        dirPath,
        (projects, prefix) => {
          const picked = pickProjectsForPath(projects, prefix);
          expect(picked.length).toBeGreaterThan(0);
          const indexes = picked.map((p) => projects.indexOf(p));
          expect(indexes).toEqual([...indexes].sort((a, b) => a - b));
        },
      ),
    );
  });

  test("keeps every project when no source root contains the path", () => {
    fc.assert(
      fc.property(fc.array(project), (projects) => {
        const outside = projects.map((p) => ({
          ...p,
          sourceRoots: p.sourceRoots?.map((root) => `other/${root}`),
        }));
        expect(pickProjectsForPath(outside, "packages/web/")).toEqual(outside);
      }),
    );
  });

  test("picks the project whose source root contains the path most closely", () => {
    const projects = [
      { slug: "root", sourceRoots: [""] },
      { slug: "web", sourceRoots: ["packages/web/", "./packages/shared"] },
      { slug: "api", sourceRoots: ["packages/api/"] },
      { slug: "unmapped" },
    ];

    const slugs = (prefix: string) =>
      pickProjectsForPath(projects, prefix).map((p) => p.slug);

    expect(slugs("packages/web/src/")).toEqual(["web"]);
    expect(slugs("packages/shared/")).toEqual(["web"]);
    expect(slugs("packages/webby/")).toEqual(["root"]);
    expect(slugs("")).toEqual(["root"]);
  });
});
