/**
 * Read pinned commits of GitHub repositories for the platform corpus scripts,
 * without checking anything out.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { FileSource } from "../../src/lib/platform-detect/detect.js";

/** Blobless clones of corpus repositories */
export const CACHE_DIR = "node_modules/.cache/platform-corpus";

function git(cwd: string, args: string[], input?: string): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf-8",
    // A missing object must fail, not be fetched one at a time with its
    // history: the code below fetches exactly what it needs.
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
    input,
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

/**
 * A {@link FileSource} over a pinned commit of a GitHub repository, from a
 * blobless clone: the tree is local, and blobs are fetched in one batch per
 * read.
 */
export function gitFileSource(repo: string, sha: string): FileSource {
  const dir = join(CACHE_DIR, repo.replace("/", "__"));
  if (!existsSync(join(dir, ".git"))) {
    mkdirSync(dir, { recursive: true });
    git(dir, ["init", "-q"]);
    git(dir, ["remote", "add", "origin", `https://github.com/${repo}`]);
    git(dir, ["config", "remote.origin.promisor", "true"]);
    git(dir, ["config", "remote.origin.partialclonefilter", "blob:none"]);
  }
  try {
    git(dir, ["cat-file", "-e", `${sha}^{tree}`]);
  } catch {
    git(dir, [
      "fetch",
      "-q",
      "--depth",
      "1",
      "--filter=blob:none",
      "origin",
      sha,
    ]);
  }
  const blobs = new Map<string, string>();
  for (const line of git(dir, ["ls-tree", "-r", "-z", sha]).split("\0")) {
    const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line);
    if (match?.[1] && match[2]) {
      blobs.set(match[2], match[1]);
    }
  }
  return {
    files: [...blobs.keys()],
    async read(paths) {
      const oids = paths.flatMap((p) => blobs.get(p) ?? []);
      if (oids.length > 0) {
        git(
          dir,
          [
            "-c",
            "fetch.negotiationAlgorithm=noop",
            "fetch",
            "-q",
            "origin",
            "--no-tags",
            "--no-write-fetch-head",
            "--recurse-submodules=no",
            "--filter=blob:none",
            "--stdin",
          ],
          `${oids.join("\n")}\n`,
        );
      }
      const contents = new Map<string, string>();
      for (const path of paths) {
        const oid = blobs.get(path);
        if (oid) {
          contents.set(path, git(dir, ["cat-file", "blob", oid]));
        }
      }
      return contents;
    },
  };
}
