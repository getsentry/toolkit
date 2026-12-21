/**
 * Agent skills that the MCP server serves through the MCP Skills extension
 * (SEP-2640). These are instructions for the agent, written in the Agent
 * Skills format under the repo's top-level skills/ folder. They are not the
 * access grants in access.ts. The skills come from agentSkillBundle.ts.
 */
import {
  type SkillSource,
  SkillsExtension,
} from "@modelcontextprotocol/server/ext/skills";
import { agentSkillBundle as bundle } from "./agentSkillBundle";

/** Skill content only changes with a deploy, so clients may cache it. */
const CACHE_TTL_MS = 60 * 60 * 1000;

function mimeTypeFor(uri: string): string {
  return uri.endsWith(".md") ? "text/markdown" : "text/plain";
}

/** Serves a fixed bundle. Every session sees the same skills. */
const source: SkillSource = {
  async list() {
    return { skills: bundle.skills };
  },
  async get(uri) {
    return bundle.skills.find((skill) => skill.uri === uri);
  },
  async read(uri) {
    const text = bundle.files[uri];
    return text === undefined
      ? undefined
      : { text, mimeType: mimeTypeFor(uri) };
  },
};

/** One instance serves every server that buildServer() creates. */
export const agentSkillsExtension = new SkillsExtension({
  source,
  cacheHint: { ttlMs: CACHE_TTL_MS, cacheScope: "public" },
});
