/**
 * Tests for `sentry event attachment list`, `view` and `download`.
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
import {
  attachmentLanguage,
  attachmentText,
  viewCommand,
} from "../../../src/commands/event/attachment/view.js";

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

vi.mock("../../../src/lib/terminal-image.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/terminal-image.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as terminalImage from "../../../src/lib/terminal-image.js";
vi.mock("../../../src/lib/formatters/highlight.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../src/lib/formatters/highlight.js")
    >();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as highlight from "../../../src/lib/formatters/highlight.js";
import { DEFAULT_SENTRY_URL } from "../../../src/lib/constants.js";
import { setOrgRegion } from "../../../src/lib/db/regions.js";
import { ApiError, ResolutionError } from "../../../src/lib/errors.js";
import { loadCommand, useEnvSandbox } from "../../helpers.js";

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

function createContext(isTTY = false) {
  const writes: string[] = [];
  const errors: string[] = [];
  const collect = (sink: string[]) => (data: string | Uint8Array) => {
    sink.push(typeof data === "string" ? data : new TextDecoder().decode(data));
    return true;
  };
  return {
    context: {
      stdout: { write: collect(writes), isTTY },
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

  test("finds the attachment by its file name", async () => {
    const getSpy = vi.mocked(apiClient.getEventAttachment);
    vi.spyOn(apiClient, "listEventAttachments").mockResolvedValue([
      { ...attachment, id: "41", name: "app.log" },
      attachment,
    ]);
    const func = await loadCommand(downloadCommand);

    await func.call(createContext().context, {}, TARGET, "crash.dmp");

    expect(downloadSpy).toHaveBeenCalledWith(
      expect.objectContaining({ attachmentId: "42" }),
    );
    expect(getSpy).not.toHaveBeenCalled();
    expect(await readFile(join(tmpDir, "crash.dmp"), "utf8")).toBe("MDMP");
  });

  test("lists the IDs when several attachments have the name", async () => {
    vi.spyOn(apiClient, "listEventAttachments").mockResolvedValue([
      attachment,
      { ...attachment, id: "43" },
    ]);
    const func = await loadCommand(downloadCommand);

    const error = await func
      .call(createContext().context, {}, TARGET, "crash.dmp")
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ResolutionError);
    expect(String((error as Error).message)).toMatch(
      /Attachment 'crash\.dmp' is ambiguous[\s\S]*42: crash\.dmp[\s\S]*43: crash\.dmp/,
    );
    expect(downloadSpy).not.toHaveBeenCalled();
  });

  test("lists the event's attachments when no attachment has the name", async () => {
    vi.spyOn(apiClient, "listEventAttachments").mockResolvedValue([attachment]);
    const func = await loadCommand(downloadCommand);

    await expect(
      func.call(createContext().context, {}, TARGET, "other.dmp"),
    ).rejects.toThrow(/'other\.dmp' was not found[\s\S]*42: crash\.dmp/);
    expect(downloadSpy).not.toHaveBeenCalled();
  });

  test("requires an attachment", async () => {
    const func = await loadCommand(downloadCommand);

    await expect(
      func.call(createContext().context, {}, TARGET),
    ).rejects.toThrow(/Event ID and attachment are required/);
  });
});

describe("event attachment view", () => {
  const log = { ...attachment, name: "app.log", mimetype: "text/plain" };
  let bytesSpy: ReturnType<typeof vi.spyOn>;
  let imageSpy: ReturnType<typeof vi.spyOn>;

  function serve(metadata: typeof attachment, body: string | Uint8Array) {
    vi.spyOn(apiClient, "getEventAttachment").mockResolvedValue(metadata);
    bytesSpy.mockResolvedValue(
      typeof body === "string" ? new TextEncoder().encode(body) : body,
    );
  }

  beforeEach(() => {
    bytesSpy = vi.spyOn(apiClient, "getEventAttachmentBytes");
    imageSpy = vi
      .spyOn(terminalImage, "terminalImage")
      .mockReturnValue(undefined);
  });

  test("prints a text attachment without terminal control sequences", async () => {
    serve(log, "line 1\r\n\u001b]0;pwned\u0007line 2\u001b[31m\tred\u202e\n");
    const { context, output } = createContext(true);
    const func = await loadCommand(viewCommand);

    await func.call(context, {}, TARGET, "42");

    expect(output()).toContain("app.log");
    expect(output()).toContain("line 1\nline 2    red\n");
    for (const control of ["\u001b", "\u0007", "\u202e"]) {
      expect(output()).not.toContain(control);
    }
  });

  test("shows a sender-chosen name and MIME type as literal text", async () => {
    serve(
      {
        ...log,
        name: "[click](https://evil.example)\u001b[2J.log",
        mimetype: "text/*plain*\u001b]0;x\u0007",
      },
      "hello\n",
    );
    const { context, output } = createContext(true);
    const func = await loadCommand(viewCommand);

    await func.call(context, {}, TARGET, "42");

    expect(output()).toContain("[click](https://evil.example).log");
    expect(output()).toContain("text/*plain*");
    expect(output()).not.toContain("\u001b");
  });

  test("returns the raw text as content in JSON, without an image", async () => {
    serve(log, "hello\n");
    const { context, output } = createContext(true);
    const func = await loadCommand(viewCommand);

    await func.call(context, { json: true }, TARGET, "42");

    expect(JSON.parse(output())).toEqual({
      ...log,
      download: downloadUrl("42"),
      content: "hello\n",
    });
    expect(imageSpy).not.toHaveBeenCalled();
  });

  test("doesn't download the file when --fields leaves out content", async () => {
    serve(log, "hello\n");
    const { context, output } = createContext(true);
    const func = await loadCommand(viewCommand);

    await func.call(
      context,
      { json: true, fields: ["name", "size"] },
      TARGET,
      "42",
    );

    expect(JSON.parse(output())).toEqual({ name: "app.log", size: log.size });
    expect(bytesSpy).not.toHaveBeenCalled();
  });

  test("separates the metadata from the content with a line", async () => {
    serve(log, "hello\n");
    const { context, output } = createContext(true);
    const func = await loadCommand(viewCommand);

    await func.call(context, {}, TARGET, "42");

    expect(output()).toMatch(/app\.log[\s\S]*\n─+\nhello\n$/);
  });

  test("prints only the content with --quiet", async () => {
    serve(log, "hello\n");
    const { context, output } = createContext(true);
    const func = await loadCommand(viewCommand);

    await func.call(context, { quiet: true }, TARGET, "42");

    expect(output()).toBe("hello\n");
  });

  test("prints only the inline image with --quiet", async () => {
    serve({ ...attachment, name: "shot.png", mimetype: "image/png" }, "PNG");
    imageSpy.mockReturnValue("<IMAGE>");
    const { context, output } = createContext(true);
    const func = await loadCommand(viewCommand);

    await func.call(context, { quiet: true }, TARGET, "42");

    expect(output()).toBe("<IMAGE>\n");
  });

  describe("on a terminal with colors", () => {
    useEnvSandbox(["SENTRY_PLAIN_OUTPUT"]);

    beforeEach(() => {
      process.env["SENTRY_PLAIN_OUTPUT"] = "0";
      vi.spyOn(highlight, "highlightCode").mockImplementation(
        (code, language) => `<${language}>${code}</${language}>`,
      );
    });

    test("indents and highlights JSON", async () => {
      serve(
        { ...attachment, name: "state.bin", mimetype: "application/json" },
        '{"cart":{"items":3,"total":null}}',
      );
      const { context, output } = createContext(true);
      const func = await loadCommand(viewCommand);

      await func.call(context, { quiet: true }, TARGET, "42");

      expect(output()).toBe(
        '<json>{\n  "cart": {\n    "items": 3,\n    "total": null\n  }\n}</json>\n',
      );
    });

    test("highlights only after removing the sender's control characters", async () => {
      serve(
        { ...attachment, name: "app.py", mimetype: "text/plain" },
        'print("hi")\u001b]0;pwned\u0007\u202e\n',
      );
      const { context, output } = createContext(true);
      const func = await loadCommand(viewCommand);

      await func.call(context, { quiet: true }, TARGET, "42");

      expect(highlight.highlightCode).toHaveBeenCalledWith('print("hi")', "py");
      expect(output()).toBe('<py>print("hi")</py>\n');
    });
  });

  test("prints JSON as it is, without highlighting, when the output is plain", async () => {
    serve(
      { ...attachment, name: "state.json", mimetype: "application/json" },
      '{"items":3}',
    );
    const { context, output } = createContext(false);
    const func = await loadCommand(viewCommand);

    await func.call(context, { quiet: true }, TARGET, "42");

    expect(output()).toBe('{"items":3}\n');
    expect(highlight.highlightCode).not.toHaveBeenCalled();
  });

  test("draws an image inline on a terminal with graphics", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]);
    serve({ ...attachment, name: "shot.png", mimetype: "image/png" }, png);
    imageSpy.mockReturnValue("<IMAGE>");
    const { context, output } = createContext(true);
    const func = await loadCommand(viewCommand);

    await func.call(context, {}, TARGET, "42");

    expect(imageSpy).toHaveBeenCalledWith(png, "image/png");
    expect(output()).toContain("shot.png");
    expect(output()).toContain("<IMAGE>");
  });

  test("skips graphics when stdout is not a terminal", async () => {
    serve(attachment, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0]));
    const { context, errors } = createContext(false);
    const func = await loadCommand(viewCommand);

    await func.call(context, {}, TARGET, "42");

    expect(imageSpy).not.toHaveBeenCalled();
    expect(errors()).toContain("Binary file. Download it with");
    expect(errors()).toContain(`event attachment download ${TARGET} 42`);
  });

  test("does not read an attachment over the size limit", async () => {
    serve({ ...attachment, size: 64 * 1024 * 1024 }, "");
    const { context, output, errors } = createContext();
    const func = await loadCommand(viewCommand);

    await func.call(context, {}, TARGET, "42");

    expect(bytesSpy).not.toHaveBeenCalled();
    expect(output()).toContain("crash.dmp");
    expect(errors()).toContain("Too large to show here (64.0 MB)");
  });
});

describe("attachmentText", () => {
  test.each([
    ["UTF-8 text", new TextEncoder().encode("héllo"), "héllo"],
    ["a NUL byte", new Uint8Array([0x68, 0, 0x69]), null],
    ["invalid UTF-8", new Uint8Array([0xff, 0xfe, 0x41]), null],
  ])("%s", (_name, bytes, expected) => {
    expect(attachmentText(bytes)).toBe(expected);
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

describe("attachmentLanguage", () => {
  test.each([
    ["state.bin", "application/json", "json"],
    ["data", "application/ld+json; charset=utf-8", "json"],
    ["report", "text/x-json", "json"],
    ["app.py", "text/plain", "py"],
    ["script", "text/x-python", "python"],
    ["layout", "application/xml", "xml"],
    ["app.log", "text/plain", undefined],
    ["notes.txt", "text/plain", undefined],
    ["crash.dmp", null, undefined],
  ])("%s (%s) → %s", (name, mimetype, language) => {
    expect(attachmentLanguage(name, mimetype)).toBe(language);
  });
});
