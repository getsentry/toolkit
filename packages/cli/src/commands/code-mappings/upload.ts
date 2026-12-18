/**
 * sentry code-mappings upload [<org>/<project>] <path>
 *
 * Bulk-upload code mappings (stack trace root → source code root) for
 * a Sentry project. Code mappings link stack trace paths to source code
 * paths in your repository, enabling source context and stack trace linking.
 *
 * ## Flow
 *
 * 1. Read and validate the JSON input file
 * 2. Resolve org/project via standard cascade
 * 3. Infer repository name and default branch from git remote (or flags)
 * 4. Upload in batches of 300
 * 5. Report created/updated/errors counts
 */

import { readFile } from "node:fs/promises";

import { getDotPath, safeParse } from "valibot";
import type { SentryContext } from "../../context.js";
import { CodeMappingsUploadOutputSchema } from "../../generated/output-schemas/code-mappings.js";
import type { CodeMappingsUploadOutputSchema as CodeMappingsUploadOutputSchemaSource } from "../../output-schemas/code-mappings.js";
import type { InferOutput } from "valibot";
import {
  CodeMappingSchema,
  uploadCodeMappings,
} from "../../lib/api/code-mappings.js";
import { sentry } from "../../lib/app-identity.js";
import {
  requireOnePath,
  type UploadArguments,
  uploadArguments,
  uploadTargetDescription,
} from "../../lib/upload-target.js";
import { buildCommand } from "../../lib/command.js";
import { parseGitRepo, parseVcsRef } from "../../lib/completion-target.js";
import { ContextError, ValidationError } from "../../lib/errors.js";
import { mdKvTable, renderMarkdown } from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { inferDefaultBranch, inferRepositoryName } from "../../lib/git.js";
import { logger } from "../../lib/logger.js";

const log = logger.withTag("code-mappings.upload");

// Types

/** Structured result for the upload command. */
type CodeMappingsUploadResult = InferOutput<
  typeof CodeMappingsUploadOutputSchemaSource
>;

// Formatter

const usageHint = () => sentry`code-mappings upload [<org>/<project>] <path>`;

/** Format human-readable output for upload results. */
function formatUploadResult(data: CodeMappingsUploadResult): string {
  const rows: [string, string][] = [
    ["Organization", data.org],
    ["Project", data.project],
    ["Repository", data.repository],
    ["Default branch", data.defaultBranch],
    ["Total mappings", String(data.totalMappings)],
    ["Created", String(data.created)],
    ["Updated", String(data.updated)],
  ];

  if (data.errors > 0) {
    rows.push(["Errors", String(data.errors)]);
  }

  let output = renderMarkdown(mdKvTable(rows));

  if (data.errorDetails.length > 0) {
    output += "\n\nErrors:\n";
    for (const err of data.errorDetails) {
      output += `  ${err.stackRoot} → ${err.sourceRoot}: ${err.detail}\n`;
    }
  }

  return output;
}

// Helpers

/**
 * Read and validate the code mappings JSON file.
 */
async function readAndValidateMappings(
  path: string,
): Promise<Array<{ stackRoot: string; sourceRoot: string }>> {
  let content: string;
  try {
    content = await readFile(path, "utf-8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new ValidationError(
        `Code mappings file '${path}' does not exist.`,
        "path",
      );
    }
    if (code === "EISDIR") {
      throw new ValidationError(
        `Path '${path}' is a directory, not a code mappings file.`,
        "path",
      );
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new ValidationError(
      `Cannot read code mappings file '${path}': ${msg}`,
      "path",
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new ValidationError(
      `Invalid code mappings file '${path}': not valid JSON`,
      "path",
    );
  }

  if (!Array.isArray(parsed)) {
    throw new ValidationError(
      `Invalid code mappings file '${path}': expected a JSON array`,
      "path",
    );
  }

  if (parsed.length === 0) {
    throw new ValidationError(
      `Code mappings file '${path}' contains no mappings`,
      "path",
    );
  }

  // Validate each entry
  const mappings: Array<{ stackRoot: string; sourceRoot: string }> = [];
  for (let i = 0; i < parsed.length; i++) {
    const result = safeParse(CodeMappingSchema, parsed[i]);
    if (!result.success) {
      const issues = result.issues
        .map((iss) => {
          const dotPath = getDotPath(iss);
          return dotPath ? `${dotPath}: ${iss.message}` : iss.message;
        })
        .join(", ");
      throw new ValidationError(
        `Invalid code mapping at index ${i}: ${issues}`,
        "path",
      );
    }
    mappings.push(result.output);
  }

  return mappings;
}

// Command

export const uploadCommand = buildCommand({
  auth: true,
  docs: {
    brief: "Upload code mappings for stack trace linking",
    fullDescription:
      "Bulk-upload code mappings (stack trace root → source code root) for " +
      "a Sentry project. Code mappings link stack trace paths to source code " +
      "paths in your repository, enabling source context, suspect commits, " +
      "and stack trace linking.\n\n" +
      "The input file must be a JSON array of objects with `stackRoot` and " +
      "`sourceRoot` fields.\n\n" +
      "Requires an Organization Token with `org:ci` scope.\n\n" +
      uploadTargetDescription(true),
    examples: [
      {
        description: "Upload code mappings from a JSON file",
        run: "code-mappings upload mappings.json",
      },
      {
        description: "Specify the repository explicitly",
        run: "code-mappings upload mappings.json --repo owner/repo",
      },
      {
        description: "Specify the repository and default branch",
        run: "code-mappings upload mappings.json --repo owner/repo --default-branch develop",
      },
      {
        description: "Output as JSON",
        run: "code-mappings upload mappings.json --json",
      },
    ],
  },
  output: {
    human: formatUploadResult,
    schema: CodeMappingsUploadOutputSchema,
  },
  parameters: {
    positional: uploadArguments({
      brief: "[<org>/<project>] <code mappings JSON file>",
      usageHint,
      single: { name: "path", brief: "Path to the code mappings JSON file" },
    }),
    flags: {
      repo: {
        kind: "parsed",
        parse: parseGitRepo,
        brief:
          "Repository name (e.g., owner/repo). Auto-detected from git remote if omitted.",
        optional: true,
      },
      "default-branch": {
        kind: "parsed",
        parse: parseVcsRef,
        brief:
          "Default branch name. Auto-detected from git remote HEAD if omitted.",
        optional: true,
      },
    },
  },
  async *func(
    this: SentryContext,
    flags: {
      repo?: string;
      "default-branch"?: string;
    },
    args: UploadArguments,
  ) {
    const mappingPath = requireOnePath(
      args.parsed,
      "Code mappings file",
      usageHint(),
    );
    // 1. Read and validate the mappings file
    const mappings = await readAndValidateMappings(mappingPath);

    // 2. Resolve org/project
    const { org, project } = await args.resolved;

    // 3. Resolve repository name and the remote it came from
    const repoInfo = flags.repo ? undefined : inferRepositoryName(this.cwd);
    const repository = flags.repo ?? repoInfo?.name ?? null;
    if (!repository) {
      throw new ContextError(
        "Repository name",
        sentry`code-mappings upload <path> --repo <owner/repo>`,
        [
          "Could not auto-detect repository from git remotes",
          "Provide --repo explicitly",
        ],
      );
    }

    // 4. Resolve default branch (from the same remote that provided the repo name)
    const defaultBranch =
      flags["default-branch"] ??
      inferDefaultBranch(repoInfo?.remote ?? "origin", this.cwd);

    log.info(
      `Uploading ${mappings.length} code mapping(s) for ${org}/${project} → ${repository}`,
    );

    // 5. Upload
    const response = await uploadCodeMappings({
      org,
      project,
      repository,
      defaultBranch,
      mappings,
    });

    // 6. Collect error details
    const errorDetails = response.mappings
      .filter((m) => m.status === "error")
      .map((m) => ({
        stackRoot: m.stackRoot,
        sourceRoot: m.sourceRoot,
        detail: m.detail ?? "Unknown error",
      }));

    // 7. Yield result
    yield new CommandOutput({
      org,
      project,
      repository,
      defaultBranch,
      created: response.created,
      updated: response.updated,
      errors: response.errors,
      totalMappings: mappings.length,
      errorDetails,
    });

    if (response.errors > 0) {
      process.exitCode = 1;
      return {
        hint: `Created: ${response.created}, Updated: ${response.updated}, Errors: ${response.errors}`,
      };
    }

    return {
      hint: `Created: ${response.created}, Updated: ${response.updated}`,
    };
  },
});
