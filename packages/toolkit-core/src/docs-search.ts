/**
 * Search over docs.sentry.io's page index, `doctree.json`, shared by the Docs
 * MCP Worker and `sentry docs list`. Callers fetch and cache the index.
 */

export const DOCS_BASE_URL = "https://docs.sentry.io";

/** Every docs page as a tree. About 6 MB of JSON. */
export const DOCTREE_URL = `${DOCS_BASE_URL}/doctree.json`;

const TRAILING_MD_RE = /\.md$/;
const TRAILING_SLASHES_RE = /\/+$/;
const QUERY_OR_FRAGMENT_RE = /[?#].*$/s;

/** A single node in the docs.sentry.io doctree.json. */
export interface DocTreeNode {
  /** Child nodes nested under this path. */
  children?: DocTreeNode[];
  /** Frontmatter fields parsed from the page's MDX. */
  frontmatter?: {
    description?: string;
    sidebar_hidden?: boolean;
    sidebar_order?: number;
    title?: string;
  };
  /** Path relative to docs.sentry.io root, e.g. "/platforms/javascript/guides/nextjs/". */
  path: string;
  /** Slug fragment, e.g. "nextjs". */
  slug?: string;
}

/** A search hit returned by {@link searchDocTree}. */
export interface DocPageHit {
  /** Optional one-line summary from frontmatter. */
  description?: string;
  /** Display title from frontmatter. */
  title: string;
  /** Absolute docs.sentry.io URL of the page (without the .md suffix). */
  url: string;
}

/**
 * Normalize a docs.sentry.io path so it works with the .md API.
 *
 * Accepts:
 *   - "/platforms/javascript/guides/nextjs/"
 *   - "/platforms/javascript/guides/nextjs"
 *   - "platforms/javascript/guides/nextjs"
 *   - "https://docs.sentry.io/platforms/javascript/guides/nextjs/"
 *   - "/platforms/javascript/guides/nextjs/.md" (no-op)
 *   - any of the above followed by a "?query" and/or "#fragment" (dropped)
 *
 * Returns a path with a single leading slash and no trailing slash.
 */
export function normalizeDocPath(path: string): string {
  // Drop the query string and fragment first: they are not part of the page
  // path, and the ".md" suffix has to land on the pathname.
  let p = path.trim().replace(QUERY_OR_FRAGMENT_RE, "");
  // Strip absolute URL prefix
  if (p === DOCS_BASE_URL || p.startsWith(`${DOCS_BASE_URL}/`)) {
    p = p.slice(DOCS_BASE_URL.length);
  }
  // Strip trailing .md if a caller mistakenly included it
  p = p.replace(TRAILING_MD_RE, "");
  // Collapse trailing slashes
  p = p.replace(TRAILING_SLASHES_RE, "");
  // Ensure single leading slash
  if (!p.startsWith("/")) {
    p = `/${p}`;
  }
  return p;
}

/** Build the public docs.sentry.io URL for a given path (no .md suffix). */
export function buildDocsUrl(path: string): string {
  const normalized = normalizeDocPath(path);
  return `${DOCS_BASE_URL}${normalized === "/" ? "" : normalized}/`;
}

/**
 * Walk the doctree, yielding every node depth-first.
 *
 * Skips nodes flagged `sidebar_hidden` since those aren't user-facing.
 */
function* walkDoctree(node: DocTreeNode): Generator<DocTreeNode> {
  if (node.frontmatter?.sidebar_hidden) {
    return;
  }
  yield node;
  if (node.children) {
    for (const child of node.children) {
      yield* walkDoctree(child);
    }
  }
}

/**
 * Path segments that are semantically equivalent to "install" / "setup".
 * Used to boost pages like /manual-setup/ when the query is install-related,
 * so they rank alongside /install/ pages rather than scoring zero.
 */
const INSTALL_SYNONYMS_RE =
  /\/(install|manual-setup|manual-install|quick-start|getting-started)\//;

/** Terms which carry little meaning in a natural-language docs question. */
const SEARCH_STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "at",
  "by",
  "do",
  "for",
  "how",
  "i",
  "in",
  "is",
  "of",
  "on",
  "the",
  "to",
  "what",
  "with",
  "you",
  "your",
]);

/** Score a page loses for each level of its path. */
const DEPTH_PENALTY = 5;

const JS_SUFFIX_RE = /\.js\b/g;

/** Bound per-node token checks for the full doctree traversal. */
export const MAX_SEARCH_TERMS = 24;

/** `next.js` as `nextjs`, the way docs paths spell it. */
function normalizeText(text: string): string {
  return text.toLowerCase().replace(JS_SUFFIX_RE, "js");
}

/** The meaningful words of a search, deduplicated and bounded. */
export function searchTerms(query: string): string[] {
  const terms = normalizeText(query).match(/[a-z0-9][a-z0-9+.#-]*/g) ?? [];
  return [...new Set(terms.filter((term) => term.length >= 2))]
    .filter((term) => !SEARCH_STOP_WORDS.has(term))
    .slice(0, MAX_SEARCH_TERMS);
}

/** Score a page against a normalized query, and count the terms it matches. */
function scorePage(
  page: { title: string; description: string; path: string },
  queryLower: string,
  terms: readonly string[],
  isInstallQuery: boolean,
): { matched: number; score: number } {
  const title = normalizeText(page.title);
  const description = normalizeText(page.description);
  const path = `${page.path.toLowerCase()}/`;

  let score = 0;
  if (title === queryLower) {
    score += 100;
  }
  if (title.includes(queryLower)) {
    score += 25;
  }
  if (path.includes(queryLower)) {
    score += 15;
  }
  if (description.includes(queryLower)) {
    score += 5;
  }

  // Full questions rarely appear verbatim in a doctree. Score their meaningful
  // terms independently so a question such as "How do I configure Next.js
  // tracing?" can still surface the tracing guide.
  let matched = 0;
  for (const term of terms) {
    let termScore = 0;
    if (title === term) {
      termScore += 30;
    }
    if (title.includes(term)) {
      termScore += 12;
    }
    if (path.includes(term)) {
      termScore += 8;
    }
    // A whole segment names the platform or feature: `/go/`, not `/django/`.
    if (path.includes(`/${term}/`)) {
      termScore += 20;
    }
    if (description.includes(term)) {
      termScore += 4;
    }
    if (termScore > 0) {
      matched += 1;
      score += termScore;
    }
  }

  // When the query is install/setup-related, treat synonymous path segments
  // as near-matches. Score 12 — just below the 15 for exact path match —
  // so /manual-setup/ pages surface for "install" queries on platforms like
  // Next.js, Android, Flutter, and React Native that don't use /install/.
  if (isInstallQuery && INSTALL_SYNONYMS_RE.test(path)) {
    score += 12;
  }

  return { matched, score };
}

/**
 * Term-aware search over the doctree's titles, descriptions, and paths.
 *
 * Not a vector search — scoring uses exact phrases plus meaningful query terms,
 * which is fast and deterministic for agent terms and user questions alike.
 * Pages that match more of the terms come first, then the higher score, less a
 * little for each level of depth so a guide ranks above its sub-pages.
 *
 * @param query  - Free-text search string (case-insensitive). Without one,
 *                 every page that passes `filter` matches, in path order.
 * @param limit  - Max results to return (default 8).
 * @param filter - Only search pages it accepts. `path` has a leading slash
 *                 and no trailing one.
 */
export function searchDocTree(
  root: DocTreeNode,
  query: string,
  limit = 8,
  filter?: (page: { title: string; path: string }) => boolean,
): DocPageHit[] {
  const queryLower = normalizeText(query).trim();

  if (!queryLower && !filter) {
    return [];
  }
  const terms = searchTerms(queryLower);
  const isInstallQuery = ["install", "setup", "manual"].some((keyword) =>
    queryLower.includes(keyword),
  );

  const hits: Array<{
    hit: DocPageHit;
    matched: number;
    path: string;
    score: number;
  }> = [];
  for (const node of walkDoctree(root)) {
    const path = normalizeDocPath(node.path);
    const title = node.frontmatter?.title ?? node.slug ?? node.path;
    const description = node.frontmatter?.description;
    if (filter && !filter({ title, path })) {
      continue;
    }
    let matched = 0;
    let score = 0;
    if (queryLower) {
      ({ matched, score } = scorePage(
        { title, description: description ?? "", path },
        queryLower,
        terms,
        isInstallQuery,
      ));
      if (score === 0) {
        continue;
      }
      score -= DEPTH_PENALTY * path.split("/").length;
    }
    hits.push({
      hit: {
        ...(description === undefined ? {} : { description }),
        title,
        url: buildDocsUrl(path),
      },
      matched,
      path,
      score,
    });
  }

  hits.sort(
    (a, b) =>
      b.matched - a.matched ||
      b.score - a.score ||
      a.path.localeCompare(b.path),
  );
  return hits.slice(0, limit).map(({ hit }) => hit);
}
