/**
 * The platform detection corpus: public repositories pinned to commits, with
 * the Sentry platforms of their apps. `script/platform-corpus.json` is
 * labeled by hand; `script/platform-corpus-auto.json` is labeled from the
 * Sentry SDKs each manifest depends on (`collect-platform-corpus.ts`).
 */

import { readFile } from "node:fs/promises";

/**
 * Where a label comes from. `human`: a person set it. `auto`: the directory's
 * direct Sentry SDK dependencies name its platforms. `pending`: the SDK
 * covers several platforms, such as `@sentry/node`, so the label waits for a
 * person and calibration leaves the row out.
 */
export type LabelSource = "human" | "auto" | "pending";

export type CorpusApp = {
  /** App directory ('' = root) */
  readonly path: string;
  /** Sentry platform IDs of the app; empty for a library */
  readonly platforms: readonly string[];
  /** `human` when absent */
  readonly source?: LabelSource;
  /** Auto rows: the direct Sentry SDK dependencies the label comes from */
  readonly sdks?: readonly string[];
};

/** A row of the auto-labeled corpus */
export type AutoCorpusApp = CorpusApp & {
  readonly source: LabelSource;
  readonly sdks: readonly string[];
};

/** A corpus repository and its labeled apps. */
export type CorpusRepo = {
  /** `owner/name` on GitHub */
  readonly repo: string;
  /** Commit the labels describe */
  readonly sha: string;
  readonly apps: readonly CorpusApp[];
};

export async function readCorpus(path: string): Promise<CorpusRepo[]> {
  return (JSON.parse(await readFile(path, "utf-8")) as { repos: CorpusRepo[] })
    .repos;
}
