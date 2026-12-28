/**
 * Builds src/agentSkills.json from the repo's top-level skills/ folder: one
 * MCP Skills extension entry per skill (with digests and sizes), plus the text
 * of every file. The server serves this bundle as-is, so it needs no hashing
 * or file access at runtime, which keeps it working on Cloudflare Workers.
 *
 * Invalid skills fail the build: skillEntry() applies the Agent Skills rules,
 * such as the frontmatter name matching the folder name.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { skillEntry } from "@modelcontextprotocol/server/ext/skills";
import type { AgentSkillBundle } from "../src/agentSkillBundle.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILLS_DIR = path.join(__dirname, "../../../skills");
const OUT_PATH = path.join(__dirname, "../src/agentSkills.json");
const BASE_URI = "skill://";

function listFiles(dir: string, prefix = ""): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        return listFiles(path.join(dir, entry.name), relativePath);
      }
      if (!entry.isFile()) {
        throw new Error(
          `${relativePath}: only plain files can ship in a skill`,
        );
      }
      return [relativePath];
    });
}

const skillNames = fs
  .readdirSync(SKILLS_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

const bundle: AgentSkillBundle = { skills: [], files: {} };
for (const skillName of skillNames) {
  const skillDir = path.join(SKILLS_DIR, skillName);
  const files = Object.fromEntries(
    listFiles(skillDir).map((file) => [
      file,
      fs.readFileSync(path.join(skillDir, file), "utf8"),
    ]),
  );
  // oxlint-disable-next-line no-await-in-loop -- builds one skill at a time so a failure names its skill
  const skill = await skillEntry(skillName, files, { baseUri: BASE_URI });
  bundle.skills.push(skill);
  for (const [file, text] of Object.entries(files)) {
    bundle.files[`${BASE_URI}${skillName}/${file}`] = text;
  }
}

fs.writeFileSync(OUT_PATH, `${JSON.stringify(bundle, null, 2)}\n`);
console.log(`✅ Generated agent skills: ${skillNames.join(", ")}`);
