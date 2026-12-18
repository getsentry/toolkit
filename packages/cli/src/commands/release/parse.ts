/**
 * The `[<org>/]<version>` positional of release commands.
 *
 * Release versions can contain special characters (`@`, `+`, `.`, `-`) and
 * slashes, so the shared ID grammar reads them as names of an org-only kind
 * (`ID_KINDS.release`).
 */

import type { LazyCommand } from "../../lib/app-identity.js";
import { ORG_TARGET } from "../../lib/completion-target.js";
import {
  ID_KINDS,
  type OrgNameInput,
  parseOrgNameInput,
} from "../../lib/id-arguments.js";
import {
  type BoundPositional,
  boundPositional,
} from "../../lib/positional-parse.js";
import { resolveOrgInput } from "../../lib/target-positional.js";

/** A fully-resolved release target: a concrete org plus the release version. */
export type ResolvedReleaseTarget = {
  /** The release version (never empty). */
  version: string;
  /** The resolved organization slug. */
  org: string;
  /** Source description when the org was auto-detected (e.g. from a DSN). */
  detectedFrom?: string | undefined;
};

/** A parsed `[<org>/]<version>` positional, bound to its org resolver. */
export type ReleaseTarget = BoundPositional<
  OrgNameInput,
  ResolvedReleaseTarget
>;

/** What the release resolver needs from the command context. */
type ReleaseTargetContext = { readonly cwd: string };

/**
 * The `[<org>/]<version>` parameter of a release command's tuple positional.
 *
 * The argument is parsed before the command runs, with the shared ID
 * grammar (`ID_KINDS.release`), so a blank version fails like any other
 * argument. Versions may hold slashes, so the org is only the lowercase slug
 * before the first one: `my-org/1.0.0` names org `my-org`, and
 * `sentry-cli@1.0/beta` is all version. `target.resolved` finds the org (from
 * the prefix, or the surrounding project context) inside `func`, after the
 * auth guard.
 *
 * @param usageHint - Single-line usage example for error messages
 * @param brief - Help text of the parameter
 */
export function releaseParameter(usageHint: LazyCommand, brief: string) {
  return {
    placeholder: "org/version",
    brief,
    parse: boundPositional(
      ORG_TARGET,
      (raw) => parseOrgNameInput(raw, ID_KINDS.release, usageHint()),
      async (
        { name: version, ...input },
        context: ReleaseTargetContext,
      ): Promise<ResolvedReleaseTarget> => {
        const { org, detectedFrom } = await resolveOrgInput(
          input,
          context.cwd,
          usageHint(),
        );
        return { version, org, detectedFrom };
      },
    ),
  } as const;
}
