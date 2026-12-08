import { appendFile, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

/**
 * Uploads the MCP evals' Vitest JSON report to Sentry Evals
 * (https://evals.sentry.dev) as one run of the `sentry-mcp` dataset, for
 * `eval.yml`. Without `SENTRY_EVALS_API_KEY`, as on fork PRs, it uploads
 * nothing.
 *
 * Usage: node scripts/sentry-evals.mjs <eval-results.json>
 */

const API_URL = "https://evals.sentry.dev";
const DATASET = "sentry-mcp";
const EVALS_DIR = "/packages/mcp-server-evals/";

/** The eval file's path inside the evals package, such as `src/evals/get-issue.eval.ts`. */
function evalFile(filename) {
  const normalized = filename.replaceAll("\\", "/");
  const index = normalized.lastIndexOf(EVALS_DIR);
  if (index === -1) {
    throw new Error(
      `Expected an eval file inside packages/mcp-server-evals: ${filename}`,
    );
  }
  return normalized.slice(index + EVALS_DIR.length);
}

/**
 * Maps one Vitest assertion and the `meta.eval` that `describeEval` from
 * `vitest-evals` records to a Sentry Evals case.
 */
function caseResult(file, assertion) {
  const evaluation = assertion.meta?.eval;
  const unfinished = assertion.status === "pending";
  // describeEval records meta.eval only once the harness run returns and the
  // judges score it, so a failure without it means the case could not run,
  // such as a model API error.
  const errored = unfinished || (assertion.status === "failed" && !evaluation);
  return {
    name: `${file} > ${assertion.fullName}`,
    status: errored ? "error" : assertion.status,
    input: assertion.title,
    output: evaluation
      ? {
          result: evaluation.output ?? null,
          tool_calls: evaluation.toolCalls ?? [],
        }
      : null,
    error:
      [
        ...assertion.failureMessages,
        ...(unfinished
          ? ["Test did not finish before Vitest wrote the report"]
          : []),
      ].join("\n") || null,
    scores: (evaluation?.scores ?? []).map((score, index) => {
      const { rationale, ...metadata } = score.metadata ?? {};
      return {
        name: score.name || `scorer-${index + 1}`,
        score: score.score ?? null,
        explanation: typeof rationale === "string" ? rationale : null,
        metadata,
      };
    }),
    attributes: { file, suite: assertion.ancestorTitles[0] ?? null },
    duration_seconds: (assertion.duration ?? 0) / 1000,
  };
}

/** Leaves out intentional skips, and reports a file that failed to load as its own error. */
export function casesFromReport(report) {
  if (!Array.isArray(report.testResults)) {
    throw new Error("Expected a Vitest JSON report with testResults");
  }
  return report.testResults.flatMap((result) => {
    const file = evalFile(result.name);
    const cases = result.assertionResults.flatMap((assertion) => {
      if (["skipped", "todo", "disabled"].includes(assertion.status)) return [];
      if (
        !["passed", "failed", "pending"].includes(assertion.status) ||
        !assertion.fullName
      ) {
        throw new Error(`Invalid assertion in ${file}`);
      }
      return [caseResult(file, assertion)];
    });
    if (
      result.status === "failed" &&
      (result.message || !cases.some(({ status }) => status !== "passed"))
    ) {
      cases.push({
        name: `${file} > [file error]`,
        status: "error",
        input: null,
        error:
          result.message ||
          "Vitest reported a file or suite failure without a test error",
        attributes: { file },
      });
    }
    return cases;
  });
}

/** Uses the PR head, not the merge commit that Actions checks out. */
async function sourceFromEnvironment(env) {
  const event = env.GITHUB_EVENT_PATH
    ? JSON.parse(await readFile(env.GITHUB_EVENT_PATH, "utf8"))
    : {};
  const pr = event.pull_request;
  const repo = env.GITHUB_REPOSITORY
    ? `${env.GITHUB_SERVER_URL ?? "https://github.com"}/${env.GITHUB_REPOSITORY}`
    : null;
  const sha = pr?.head.sha ?? env.GITHUB_SHA ?? null;
  return {
    trigger: env.GITHUB_ACTIONS === "true" ? env.GITHUB_EVENT_NAME : "local",
    actor: env.GITHUB_ACTOR ?? null,
    branch: pr?.head.ref ?? env.GITHUB_REF_NAME ?? null,
    sha,
    base_sha: pr?.base.sha ?? null,
    pr_number: pr?.number ?? null,
    pr_url: pr?.html_url ?? null,
    pr_author: pr?.user?.login ?? null,
    commit_url: repo && sha ? `${repo}/commit/${sha}` : null,
    run_url:
      repo && env.GITHUB_RUN_ID
        ? `${repo}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT ?? "1"}`
        : null,
  };
}

/** Bounds the wait and never retries: run creation has no idempotency key. */
async function post(endpoint, body, apiKey) {
  const response = await fetch(`${API_URL}${endpoint}`, {
    method: "POST",
    redirect: "error",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    // The body can echo the key or case content, so it is not printed.
    throw new Error(
      `Sentry Evals POST ${endpoint} failed (HTTP ${response.status})`,
    );
  }
  return await response.json();
}

/** Publishes the report as one run and returns its URL, or undefined without an API key. */
export async function reportEvals(file, env = process.env) {
  if (!file)
    throw new Error("Usage: node scripts/sentry-evals.mjs <eval-results.json>");
  const apiKey = env.SENTRY_EVALS_API_KEY?.trim();
  if (!apiKey) {
    console.log(
      "Sentry Evals upload skipped: SENTRY_EVALS_API_KEY is not set.",
    );
    return undefined;
  }

  const report = JSON.parse(await readFile(file, "utf8"));
  const cases = casesFromReport(report);
  if (cases.length === 0) throw new Error("No completed eval cases to upload");
  if (new Set(cases.map(({ name }) => name)).size !== cases.length) {
    throw new Error("Duplicate case names: refusing to overwrite eval results");
  }
  const attempt = env.GITHUB_RUN_ID
    ? `${env.GITHUB_RUN_ID} / attempt ${env.GITHUB_RUN_ATTEMPT ?? "1"}`
    : "local";
  const created = await post(
    "/api/runs",
    {
      dataset: DATASET,
      agent: DATASET,
      name: `${DATASET} / ${attempt}`,
      created_at: new Date(report.startTime).toISOString(),
      source: await sourceFromEnvironment(env),
      metadata: { repository: env.GITHUB_REPOSITORY ?? null },
      scenarios: cases.map(({ name }) => ({ name })),
    },
    apiKey,
  );
  const id = created.id;
  if (typeof id !== "string" || !id)
    throw new Error("Sentry Evals returned no run id");
  const url = `${API_URL}/run/${encodeURIComponent(id)}`;
  console.log(`Sentry Evals run: ${url}`);
  if (env.GITHUB_STEP_SUMMARY) {
    await appendFile(
      env.GITHUB_STEP_SUMMARY,
      `\nSentry Evals: [${DATASET}](${url})\n`,
    );
  }

  // One case per request bounds the payload and keeps the cases uploaded
  // before a failure. Running this again creates a new run.
  for (const result of cases) {
    // oxlint-disable-next-line no-await-in-loop -- one case per request, in order
    const accepted = await post(
      `/api/runs/${encodeURIComponent(id)}/cases`,
      { run_id: id, scenarios: [result] },
      apiKey,
    );
    if (accepted.id !== id || accepted.reported !== 1 || accepted.total !== 1) {
      throw new Error(`Sentry Evals did not accept case: ${result.name}`);
    }
  }
  console.log(`Uploaded ${cases.length} cases to ${url}`);
  return url;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await reportEvals(process.argv[2]);
}
