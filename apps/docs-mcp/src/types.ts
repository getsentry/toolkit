// ── Cloudflare Worker Env ───────────────────────────────────────────

/** Runtime shape of Cloudflare's version_metadata binding. */
export interface WorkerVersionMetadata {
  id: string;
  tag: string;
  timestamp: string;
}

export interface Env {
  CF_VERSION_METADATA: WorkerVersionMetadata;
  /** OpenRouter API key — routes both the primary and fallback docs agent models. */
  OPENROUTER_API_KEY?: string;
}
