/**
 * Tests for `sentry event attachment list` and `sentry event attachment download`.
 *
 * Drives the commands through their wrapper `loader()`. The attachment API
 * calls are spied; the download writes a real file into a temp cwd.
 */

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  defaultOutputName,
  downloadCommand,
} from "../../../src/commands/event/attachment/download.js";
import { listCommand } from "../../../src/commands/event/attachment/list.js";

vi.mock("../../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../../src/lib/api-client.js";

vi.mock("../../../src/lib/resolve-target.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/resolve-target.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../src/lib/resolve-target.js";
import { DEFAULT_SENTRY_URL } from "../../../src/lib/constants.js";
import { setOrgRegion } from "../../../src/lib/db/regions.js";
import { ApiError } from "../../../src/lib/errors.js";
import { loadCommand } from "../../helpers.js";

const EVENT_ID = "abc123def456abc123def456abc123de";
const TARGET = `test-org/test-proj/${EVENT_ID}`;

const attachment = {
  id: "42",
  event_id: EVENT_ID,
  type: "event.minidump",
  name: "crash.dmp",
  mimetype: "application/octet-stream",
  dateCreated: "2026-07-16T12:00:00Z",
  size: 2048,
  headers: {},
  sha1: null,
};
const downloadUrl = (id: string) =>
  `${DEFAULT_SENTRY_URL}/api/0/projects/test-org/test-proj/events/${EVENT_ID}/attachments/${id}/?download=1`;

let tmpDir: string;

function createContext() {
  const writes: string[] = [];
  const errors: string[] = [];
  const collect = (sink: string[]) => (data: string | Uint8Array) => {
    sink.push(typeof data === "string" ? data : new TextDecoder().decode(data));
    return true;
  };
  return {
    context: {
      stdout: { write: collect(writes), isTTY: false },
      stderr: { write: collect(errors) },
      cwd: tmpDir,
    },
    output: () => writes.join(""),
    errors: () => errors.join(""),
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
  tmpDir = await mkdtemp(join(tmpdir(), "event-attachment-"));
  setOrgRegion("test-org", DEFAULT_SENTRY_URL);
  // The event is found where the target says, unless a test says otherwise
  vi.spyOn(apiClient, "getEvent").mockResolvedValue({ eventID: EVENT_ID });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(tmpDir, { recursive: true, force: true });
});

describe("event attachment list", () => {
  test("lists attachments with download URLs in JSON", async () => {
    const listSpy = vi
      .spyOn(apiClient, "listEventAttachments")
      .mockResolvedValue([attachment, { ...attachment, id: "43" }]);
    const { context, output } = createContext();
    const func = await loadCommand(listCommand);

    await func.call(context, { fresh: false, json: true }, TARGET);

    expect(listSpy).toHaveBeenCalledWith("test-org", "test-proj", EVENT_ID);
    expect(JSON.parse(output())).toEqual([
      { ...attachment, download: downloadUrl("42") },
      { ...attachment, id: "43", download: downloadUrl("43") },
    ]);
  });

  test("renders a table and hints the download command", async () => {
    vi.spyOn(apiClient, "listEventAttachments").mockResolvedValue([attachment]);
    const { context, output, errors } = createContext();
    const func = await loadCommand(listCommand);

    await func.call(context, { fresh: false }, TARGET);

    expect(output()).toContain("crash.dmp");
    expect(output()).toContain("2.0 KB");
    expect(errors()).toContain(`sentry event attachment download ${TARGET} 42`);
  });

  test("says so when the event has no attachments", async () => {
    vi.spyOn(apiClient, "listEventAttachments").mockResolvedValue([]);
    const { context, output } = createContext();
    const func = await loadCommand(listCommand);

    await func.call(context, { fresh: false }, TARGET);

    expect(output()).toContain("No attachments found.");
  });

  test.each([
    ["an auto-detected project", EVENT_ID],
    ["an explicit project", `test-org/wrong-proj/${EVENT_ID}`],
  ])("finds the event's real project when %s lacks it", async (_, arg) => {
    vi.spyOn(resolveTarget, "resolveOrgAndProject").mockResolvedValue({
      org: "test-org",
      project: "wrong-proj",
      orgDisplay: "test-org",
      projectDisplay: "wrong-proj",
    });
    vi.spyOn(apiClient, "getEvent").mockRejectedValue(
      new ApiError("Failed to get event", 404),
    );
    vi.spyOn(apiClient, "resolveEventInOrg").mockResolvedValue({
      org: "test-org",
      project: "test-proj",
      event: { eventID: EVENT_ID },
    });
    const listSpy = vi
      .spyOn(apiClient, "listEventAttachments")
      .mockResolvedValue([attachment]);
    const func = await loadCommand(listCommand);

    await func.call(createContext().context, { fresh: false }, arg);

    expect(listSpy).toHaveBeenCalledWith("test-org", "test-proj", EVENT_ID);
  });

  test("requires an event ID", async () => {
    const func = await loadCommand(listCommand);

    await expect(
      func.call(createContext().context, { fresh: false }),
    ).rejects.toThrow(/Event ID is required/);
  });
});

describe("event attachment download", () => {
  let downloadSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.spyOn(apiClient, "getEventAttachment").mockResolvedValue(attachment);
    downloadSpy = vi
      .spyOn(apiClient, "downloadEventAttachment")
      .mockImplementation(async () => Readable.from([Buffer.from("MDMP")]));
  });

  test("writes to the attachment's name in cwd and reports it in JSON", async () => {
    const { context, output } = createContext();
    const func = await loadCommand(downloadCommand);

    await func.call(context, { json: true }, TARGET, "42");

    const dest = join(tmpDir, "crash.dmp");
    expect(downloadSpy).toHaveBeenCalledWith({
      org: "test-org",
      project: "test-proj",
      eventId: EVENT_ID,
      attachmentId: "42",
    });
    expect(await readFile(dest, "utf8")).toBe("MDMP");
    expect(JSON.parse(output())).toEqual({
      ...attachment,
      download: downloadUrl("42"),
      output: dest,
    });
  });

  test("writes to --output, creating parent directories", async () => {
    const func = await loadCommand(downloadCommand);

    await func.call(
      createContext().context,
      { output: "nested/dir/crash.dmp" },
      TARGET,
      "42",
    );

    expect(await readFile(join(tmpDir, "nested/dir/crash.dmp"), "utf8")).toBe(
      "MDMP",
    );
  });

  test("does not replace an existing file without --force", async () => {
    await writeFile(join(tmpDir, "crash.dmp"), "MINE");
    const func = await loadCommand(downloadCommand);

    await expect(
      func.call(createContext().context, {}, TARGET, "42"),
    ).rejects.toThrow(/crash\.dmp already exists\. Pass --force/);
    expect(await readFile(join(tmpDir, "crash.dmp"), "utf8")).toBe("MINE");
    expect(downloadSpy).not.toHaveBeenCalled();

    await func.call(createContext().context, { force: true }, TARGET, "42");
    expect(await readFile(join(tmpDir, "crash.dmp"), "utf8")).toBe("MDMP");
  });

  test("writes the bytes to stdout with --output -", async () => {
    const { context, output } = createContext();
    const func = await loadCommand(downloadCommand);

    await func.call(context, { output: "-", json: true }, TARGET, "42");

    expect(output()).toBe("MDMP");
  });

  test("rejects a non-numeric attachment ID", async () => {
    const func = await loadCommand(downloadCommand);

    await expect(
      func.call(createContext().context, {}, TARGET, "crash.dmp"),
    ).rejects.toThrow(/Invalid attachment ID 'crash.dmp'/);
    expect(downloadSpy).not.toHaveBeenCalled();
  });

  test("requires an attachment ID", async () => {
    const func = await loadCommand(downloadCommand);

    await expect(
      func.call(createContext().context, {}, TARGET),
    ).rejects.toThrow(/Event ID and attachment ID are required/);
  });
});

describe("defaultOutputName", () => {
  test.each([
    ["crash.dmp", "crash.dmp"],
    ["../../.bashrc", "bashrc"],
    ["..", "attachment-42"],
    ["", "attachment-42"],
  ])("%j → %s", (name, expected) => {
    expect(defaultOutputName({ id: "42", name })).toBe(expected);
  });
});
