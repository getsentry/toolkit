import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { mswServer } from "@sentry/mcp-server-mocks";
import { UserInputError } from "../../errors";
import approveSnapshot, {
  approveSnapshotOutputSchema,
} from "./approve-snapshot.js";
import { getServerContext } from "../../test-setup.js";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content.js";

const approveUrl =
  "https://sentry.io/api/0/organizations/sentry/preprodartifacts/231949/approve/";

function mockApprove(status: number, detail: string) {
  mswServer.use(
    http.post(approveUrl, async ({ request }) => {
      expect(await request.json()).toEqual({ feature_type: "snapshots" });
      return HttpResponse.json({ detail }, { status });
    }),
  );
}

async function callHandler() {
  return await approveSnapshot.handler(
    { organizationSlug: "sentry", snapshotId: "231949", regionUrl: null },
    getServerContext(),
  );
}

function getContent(result: unknown) {
  assertStructuredOnlyResult(result);
  const content = getStructuredContent(result);
  return approveSnapshotOutputSchema.parse(content);
}

describe("approve_snapshot", () => {
  it("reports a new approval", async () => {
    mockApprove(201, "Approved");

    expect(getContent(await callHandler())).toMatchInlineSnapshot(`
      {
        "organizationSlug": "sentry",
        "result": "approved",
        "snapshotId": "231949",
        "url": "https://sentry.sentry.io/preprod/snapshots/231949/",
      }
    `);
  });

  it("reports an existing approval", async () => {
    mockApprove(200, "Already approved");

    expect(getContent(await callHandler()).result).toBe("already_approved");
  });

  it("passes through why the build cannot be approved", async () => {
    mockApprove(400, "This build doesn't need approval");

    const promise = callHandler();
    await expect(promise).rejects.toThrow(UserInputError);
    await expect(promise).rejects.toThrow("This build doesn't need approval");
  });
});
