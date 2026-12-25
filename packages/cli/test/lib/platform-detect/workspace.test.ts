/**
 * Tests for the workspace graph in src/lib/platform-detect/workspace.ts.
 */

import { describe, expect, test } from "vitest";
import { parseManifest } from "../../../src/lib/platform-detect/manifests.js";
import {
  analyzeWorkspaces,
  globToRegExp,
} from "../../../src/lib/platform-detect/workspace.js";

function graph(files: Record<string, string>) {
  const paths = Object.keys(files);
  const dirs = new Set<string>();
  for (const file of paths) {
    const parts = file.split("/");
    for (let i = 1; i < parts.length; i += 1) {
      dirs.add(parts.slice(0, i).join("/"));
    }
  }
  const contents = new Map(Object.entries(files));
  const manifests = paths.flatMap((p) => {
    const m = parseManifest(p, files[p] ?? "");
    return m ? [m] : [];
  });
  const g = analyzeWorkspaces({
    files: paths,
    dirs: [...dirs],
    contents,
    manifests,
  });
  return {
    roots: [...g.roots].sort(),
    members: [...g.members].sort(),
    dependedOn: [...g.dependedOn].sort(),
  };
}

describe("Nx", () => {
  test("projects with a project.json are members without package-manager workspaces", () => {
    expect(
      graph({
        "nx.json": "{}",
        "apps/web/project.json": "{}",
        "libs/ui/project.json": "{}",
        "tools/readme.md": "",
      }),
    ).toEqual({
      roots: [""],
      members: ["apps/web", "libs/ui"],
      dependedOn: [],
    });
  });
});

describe("globToRegExp", () => {
  test("`*` stays in one segment, `**` spans any", () => {
    expect(globToRegExp("packages/*").test("packages/ui")).toBe(true);
    expect(globToRegExp("packages/*").test("packages/ui/src")).toBe(false);
    expect(globToRegExp("apps/**").test("apps/web/admin")).toBe(true);
    expect(globToRegExp("**/svc").test("svc")).toBe(true);
  });
});

describe("analyzeWorkspaces", () => {
  test("npm workspaces: members, negations, and packages others depend on", () => {
    expect(
      graph({
        "package.json": JSON.stringify({
          workspaces: ["apps/*", "packages/*", "!packages/legacy"],
        }),
        "apps/web/package.json": JSON.stringify({
          name: "web",
          dependencies: { "@acme/ui": "workspace:*" },
        }),
        "packages/ui/package.json": JSON.stringify({ name: "@acme/ui" }),
        "packages/legacy/package.json": JSON.stringify({ name: "legacy" }),
      }),
    ).toEqual({
      roots: [""],
      members: ["apps/web", "packages/ui"],
      dependedOn: ["packages/ui"],
    });
  });

  test("pnpm, go.work, Gradle settings, and solutions", () => {
    expect(
      graph({
        "pnpm-workspace.yaml":
          "packages:\n  - 'apps/*'\n  # comment\n  - \"libs/*\"\n",
        "apps/api/package.json": "{}",
        "libs/db/package.json": "{}",
        "go/go.work": "go 1.22\n\nuse (\n  ./cmd/server\n  ./pkg/core\n)\n",
        "go/cmd/server/go.mod":
          "module example.com/server\nrequire example.com/core v0.0.0\n",
        "go/pkg/core/go.mod": "module example.com/core\n",
        "android/settings.gradle.kts": 'include(":app", ":core:data")\n',
        "android/app/build.gradle.kts":
          'dependencies { implementation(project(":core:data")) }\n',
        "android/core/data/build.gradle.kts": "",
        "dotnet/Acme.sln":
          'Project("{FAE04EC0}") = "Web", "src\\Web\\Web.csproj", "{1}"\nEndProject\n',
        "dotnet/src/Web/Web.csproj":
          '<Project><ItemGroup><ProjectReference Include="..\\Core\\Core.csproj" /></ItemGroup></Project>',
        "dotnet/src/Core/Core.csproj": "<Project />",
      }),
    ).toEqual({
      roots: ["", "android", "dotnet", "go"],
      members: [
        "android/app",
        "android/core/data",
        "apps/api",
        "dotnet/src/Web",
        "go/cmd/server",
        "go/pkg/core",
        "libs/db",
      ],
      dependedOn: ["android/core/data", "dotnet/src/Core", "go/pkg/core"],
    });
  });

  test("Gradle include lists across lines, but not includeBuild", () => {
    expect(
      graph({
        "settings.gradle.kts":
          'includeBuild("build-logic")\ninclude(\n  ":app",\n  ":lib"\n)\ninclude \':tool\'\n',
        "app/build.gradle.kts": "",
        "lib/build.gradle.kts": "",
        "tool/build.gradle": "",
        "build-logic/build.gradle.kts": "",
      }).members,
    ).toEqual(["app", "lib", "tool"]);
  });
});
