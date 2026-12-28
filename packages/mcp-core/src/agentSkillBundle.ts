/**
 * The agent skills built from the repo's top-level skills/ folder. The MCP
 * server serves them through the Skills extension (agent-skills.ts), and the
 * CLI installs them next to its own skill.
 *
 * scripts/generate-agent-skills.ts builds agentSkills.json at build time.
 */
import type { Skill } from "@modelcontextprotocol/server/ext/skills";
import agentSkillsData from "./agentSkills.json" with { type: "json" };

/** The generated catalog: one entry per skill, and each file's text by URI. */
export interface AgentSkillBundle {
  skills: Skill[];
  files: Record<string, string>;
}

export const agentSkillBundle = agentSkillsData as AgentSkillBundle;
