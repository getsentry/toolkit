/**
 * Where download commands write what they fetch.
 *
 * `build download`, `event attachment download` and `replay download` share
 * one `--output` contract: by default the file takes its own name (the
 * attachment's or artifact's name) in the current directory, `--output -`
 * writes the bytes to stdout, and an existing file is replaced only with
 * `--force`. Names can come from whoever sent the data, such as an
 * attachment's name, so they are reduced to a safe basename first.
 */

import { createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { once } from "node:events";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ValidationError } from "./errors.js";
import { CommandOutput } from "./formatters/output.js";
import { logger } from "./logger.js";

const log = logger.withTag("download-output");

/** The `--output` value that writes the download to stdout. */
export const STDOUT_OUTPUT = "-";

/** Longest file name kept, below the 255-byte limit of common filesystems. */
const MAX_FILE_NAME_LENGTH = 200;

/** `--force` for download commands: replace an existing output file. */
export const OVERWRITE_FLAG = {
  kind: "boolean" as const,
  brief: "Replace the output file if it already exists",
  default: false,
} as const;

/**
 * `-f` → `--force` for download commands. They have no `--fresh`, so `-f`
 * is free; see `design/sentry-cli.md`.
 */
export const OVERWRITE_ALIASES = { f: "force" } as const;

/**
 * Reduce a name that may come from outside, such as an attachment's name or a
 * `Content-Disposition` header, to a file name that stays in its directory:
 * no directories, no control characters, no characters Windows rejects, and
 * no leading dots, so it can't become `..` or a dotfile such as `.npmrc`.
 *
 * @returns The safe name, or `undefined` when nothing usable is left
 */
export function safeFileName(
  name: string | null | undefined,
): string | undefined {
  if (!name) {
    return;
  }
  const safe = basename(name.replaceAll("\\", "/"))
    // oxlint-disable-next-line no-control-regex -- strips control characters
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[<>:"|?*]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, MAX_FILE_NAME_LENGTH)
    .trim();
  return safe || undefined;
}

/**
 * The file name a `Content-Disposition` header suggests, made safe with
 * {@link safeFileName}. Prefers the RFC 5987 `filename*` form.
 */
export function contentDispositionFileName(
  header: string | null | undefined,
): string | undefined {
  if (!header) {
    return;
  }
  const extended = /filename\*\s*=\s*(?:UTF-8|utf-8)?'[^']*'([^;]+)/.exec(
    header,
  )?.[1];
  if (extended) {
    try {
      return safeFileName(decodeURIComponent(extended.trim()));
    } catch (error) {
      // Malformed percent-encoding: fall back to the plain parameter.
      log.debug("Ignoring a malformed Content-Disposition filename*", error);
    }
  }
  const plain = /filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))/.exec(header);
  return safeFileName(
    plain?.[1]?.replace(/\\(.)/g, "$1") ?? plain?.[2]?.trim(),
  );
}

/** What a download writes: a whole text body, or a stream of chunks. */
export type DownloadBody = string | AsyncIterable<Uint8Array>;

/**
 * Write a download to `path`, creating its directory. Without `force`, an
 * existing file is left alone and the command fails, so a download never
 * replaces a file by name alone. The file is opened before `body` is called,
 * so a refused path costs no request. A partial file is removed on failure.
 *
 * @param body - The bytes, or a function that starts the request for them
 * @throws {ValidationError} When `path` exists and `force` is not set
 */
export async function writeDownloadFile(
  path: string,
  body: DownloadBody | (() => Promise<DownloadBody>),
  force: boolean,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const file = createWriteStream(path, { flags: force ? "w" : "wx" });
  try {
    await once(file, "open");
  } catch (error) {
    if (body instanceof Readable) {
      body.destroy();
    }
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new ValidationError(
        `${path} already exists. Pass --force to replace it, or --output to choose another path.`,
        "output",
      );
    }
    throw error;
  }
  try {
    const data = typeof body === "function" ? await body() : body;
    await pipeline(
      Readable.from(typeof data === "string" ? [data] : data),
      file,
    );
  } catch (error) {
    file.destroy();
    await rm(path, { force: true });
    throw error;
  }
}

/**
 * Yield a download's bytes as raw command output, for `--output -`. Binary
 * output skips the formatters, so stdout gets the bytes unchanged.
 */
export async function* downloadToStdout(
  body: DownloadBody,
): AsyncGenerator<CommandOutput<Uint8Array>, void, undefined> {
  if (typeof body === "string") {
    yield new CommandOutput(new TextEncoder().encode(body));
    return;
  }
  for await (const chunk of body) {
    yield new CommandOutput(chunk);
  }
}
