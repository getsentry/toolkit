import { describe, it, expect } from "vitest";
import {
  ACCESS,
  ACTIVE_ACCESS,
  ALL_ACCESS,
  DEFAULT_ACCESS,
  isValidAccess,
  parseAccess,
  isEnabledByAccess,
  findRetainedAccessTools,
  type Access,
} from "./access";
import tools from "./tools";
import accessDefinitions from "./accessDefinitions";

function getGeneratedAccessToolNames(accessId: string) {
  const access = accessDefinitions.find(
    (definition) => definition.id === accessId,
  );
  expect(access).toBeDefined();

  return new Set(access?.tools?.map((definition) => definition.name) ?? []);
}

function getGeneratedAccessToolDescription(accessId: string, toolName: string) {
  const access = accessDefinitions.find(
    (definition) => definition.id === accessId,
  );
  expect(access).toBeDefined();

  const tool = access?.tools?.find(
    (definition) => definition.name === toolName,
  );
  expect(tool).toBeDefined();

  return tool?.description ?? "";
}

describe("access module", () => {
  it("does not advertise workflow-only tools in generated access prompts", () => {
    for (const access of accessDefinitions) {
      expect(access.tools?.map((tool) => tool.name) ?? []).not.toContain(
        "onboarding_status_update",
      );
    }
  });

  describe("ACCESS registry", () => {
    it("has all expected access", () => {
      expect(ACCESS.inspect).toBeDefined();
      expect(ACCESS.triage).toBeDefined();
      expect(ACCESS["project-management"]).toBeDefined();
      expect(ACCESS.seer).toBeDefined();
      expect(ACCESS.docs).toBeDefined();
      expect("preprod" in ACCESS).toBe(false);
    });

    it("includes metadata for each access", () => {
      for (const access of Object.values(ACCESS)) {
        expect(access.id).toBeTruthy();
        expect(access.name).toBeTruthy();
        expect(access.description).toBeTruthy();
        expect(typeof access.defaultEnabled).toBe("boolean");
        expect(typeof access.order).toBe("number");
      }
    });

    it("marks docs as a deprecated legacy access", () => {
      expect(ACCESS.docs.deprecated).toBe(true);
    });
  });

  describe("DEFAULT_ACCESS", () => {
    it("includes only default-enabled access", () => {
      expect(DEFAULT_ACCESS).toContain("inspect");
      expect(DEFAULT_ACCESS).toContain("seer");
      expect(DEFAULT_ACCESS).not.toContain("docs");
      expect(DEFAULT_ACCESS).not.toContain("triage");
      expect(DEFAULT_ACCESS).not.toContain("project-management");
    });

    it("has exactly 2 default access", () => {
      expect(DEFAULT_ACCESS.length).toBe(2);
    });
  });

  describe("ACTIVE_ACCESS", () => {
    it("excludes deprecated legacy access", () => {
      expect(ACTIVE_ACCESS).toEqual([
        "inspect",
        "seer",
        "triage",
        "project-management",
        "snapshots",
      ]);
      expect(ACTIVE_ACCESS).not.toContain("docs");
    });
  });

  describe("isValidAccess", () => {
    it("returns true for valid access", () => {
      expect(isValidAccess("inspect")).toBe(true);
      expect(isValidAccess("triage")).toBe(true);
      expect(isValidAccess("project-management")).toBe(true);
      expect(isValidAccess("seer")).toBe(true);
      expect(isValidAccess("docs")).toBe(true);
    });

    it("returns false for invalid access", () => {
      expect(isValidAccess("invalid")).toBe(false);
      expect(isValidAccess("")).toBe(false);
      expect(isValidAccess("INSPECT")).toBe(false);
      expect(isValidAccess("preprod")).toBe(false);
      expect(isValidAccess("toString")).toBe(false);
    });
  });

  describe("parseAccess", () => {
    it("parses comma-separated string", () => {
      const { valid, invalid } = parseAccess("inspect,triage,docs");
      expect(valid.size).toBe(3);
      expect(valid.has("inspect")).toBe(true);
      expect(valid.has("triage")).toBe(true);
      expect(valid.has("docs")).toBe(true);
      expect(invalid.length).toBe(0);
    });

    it("parses array of access", () => {
      const { valid, invalid } = parseAccess(["inspect", "triage"]);
      expect(valid.size).toBe(2);
      expect(valid.has("inspect")).toBe(true);
      expect(valid.has("triage")).toBe(true);
      expect(invalid.length).toBe(0);
    });

    it("separates valid and invalid access", () => {
      const { valid, invalid } = parseAccess(
        "inspect,invalid1,triage,invalid2",
      );
      expect(valid.size).toBe(2);
      expect(valid.has("inspect")).toBe(true);
      expect(valid.has("triage")).toBe(true);
      expect(invalid).toEqual(["invalid1", "invalid2"]);
    });

    it("trims whitespace from access", () => {
      const { valid, invalid } = parseAccess(" inspect , triage , docs ");
      expect(valid.size).toBe(3);
      expect(valid.has("inspect")).toBe(true);
      expect(invalid.length).toBe(0);
    });

    it("handles empty input", () => {
      const { valid, invalid } = parseAccess("");
      expect(valid.size).toBe(0);
      expect(invalid.length).toBe(0);
    });

    it("handles null/undefined input", () => {
      const { valid, invalid } = parseAccess(null);
      expect(valid.size).toBe(0);
      expect(invalid.length).toBe(0);
    });

    it("ignores empty strings in array", () => {
      const { valid, invalid } = parseAccess(["inspect", "", "triage"]);
      expect(valid.size).toBe(2);
      expect(invalid.length).toBe(0);
    });

    it("treats legacy preprod access as invalid by default", () => {
      const { valid, invalid } = parseAccess(["preprod"]);
      expect(valid).toEqual(new Set());
      expect(invalid).toEqual(["preprod"]);
    });

    it("does not treat object prototype properties as access", () => {
      const { valid, invalid } = parseAccess(["toString"]);
      expect(valid).toEqual(new Set());
      expect(invalid).toEqual(["toString"]);
    });
  });

  describe("isEnabledByAccess", () => {
    it("returns true when any tool access is granted", () => {
      const grantedAccess = new Set<Access>(["inspect", "docs"]);
      expect(isEnabledByAccess(grantedAccess, ["inspect"])).toBe(true);
      expect(isEnabledByAccess(grantedAccess, ["docs"])).toBe(true);
      expect(isEnabledByAccess(grantedAccess, ["inspect", "triage"])).toBe(
        true,
      );
    });

    it("returns false when no tool access is granted", () => {
      const grantedAccess = new Set<Access>(["inspect", "docs"]);
      expect(isEnabledByAccess(grantedAccess, ["triage"])).toBe(false);
      expect(
        isEnabledByAccess(grantedAccess, ["triage", "project-management"]),
      ).toBe(false);
    });

    it("returns false when grantedAccess is undefined", () => {
      expect(isEnabledByAccess(undefined, ["inspect"])).toBe(false);
    });

    it("returns false when toolAccess is empty", () => {
      const grantedAccess = new Set<Access>(["inspect"]);
      expect(isEnabledByAccess(grantedAccess, [])).toBe(false);
    });
  });

  describe("generated access definitions", () => {
    it("lists tools for each access", () => {
      const inspectToolNames = getGeneratedAccessToolNames("inspect");
      const triageToolNames = getGeneratedAccessToolNames("triage");

      expect(inspectToolNames).toContain("get_snapshot_image");
      expect(triageToolNames).not.toContain("get_snapshot_image");
    });

    it("omits monitor resource guidance when the inspect access is not enabled", () => {
      const inspectDescription = getGeneratedAccessToolDescription(
        "inspect",
        "get_sentry_resource",
      );
      const triageDescription = getGeneratedAccessToolDescription(
        "triage",
        "get_sentry_resource",
      );

      expect(inspectDescription).toContain("monitors");

      expect(triageDescription).not.toContain("monitors");
    });
  });
});

describe("findRetainedAccessTools", () => {
  function grantAfterDisabling(disabled: Access[]): Set<Access> {
    return new Set(
      ACTIVE_ACCESS.filter((access) => !disabled.includes(access)),
    );
  }

  it("reports docs tools that inspect still grants", () => {
    expect(
      findRetainedAccessTools(tools, grantAfterDisabling(["docs"]), "docs"),
    ).toEqual({ tools: ["get_doc", "search_docs"], grantedBy: ["inspect"] });
  });

  it("returns undefined when disabling seer removes seer-only tools", () => {
    expect(
      findRetainedAccessTools(tools, grantAfterDisabling(["seer"]), "seer"),
    ).toBeUndefined();
  });

  it("returns undefined when no other granted access keeps the tools", () => {
    expect(
      findRetainedAccessTools(
        tools,
        grantAfterDisabling(["docs", "inspect"]),
        "docs",
      ),
    ).toBeUndefined();
  });

  it("ignores foundational tools that list every access", () => {
    const registry = {
      whoami: { access: ALL_ACCESS },
      only_triage: { access: ["triage"] as Access[] },
    };
    expect(
      findRetainedAccessTools(registry, new Set(["inspect"]), "triage"),
    ).toBeUndefined();
  });
});
