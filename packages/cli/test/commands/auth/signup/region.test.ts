import { describe, expect, test } from "vitest";
import { suggestedRegion } from "../../../../src/commands/auth/signup/start.js";

describe("suggestedRegion", () => {
  test("suggests the EU for European time zones", () => {
    expect(suggestedRegion("Europe/Berlin")).toBe("de");
    expect(suggestedRegion("Europe/London")).toBe("de");
    expect(suggestedRegion("Atlantic/Canary")).toBe("de");
  });

  test("suggests the US everywhere else", () => {
    expect(suggestedRegion("America/Los_Angeles")).toBe("us");
    expect(suggestedRegion("Asia/Taipei")).toBe("us");
    expect(suggestedRegion("UTC")).toBe("us");
  });
});
