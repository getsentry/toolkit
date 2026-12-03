import { Prose } from "../ui/prose";
import InstallTabs, { Tab } from "./install-tabs";
import { AmpInstructions } from "./instructions/amp";
import { AntigravityInstructions } from "./instructions/antigravity";
// Import IDE instruction components
import { ClaudeCodeInstructions } from "./instructions/claude-code";
import { CodexCLIInstructions } from "./instructions/codex-cli";
import { FxInstructions } from "./instructions/fx";
import { GrokBuildInstructions } from "./instructions/grok-build";
import { OpenCodeInstructions } from "./instructions/opencode";
import { PiInstructions } from "./instructions/pi";
import { VSCodeInstructions } from "./instructions/vscode";
import { WarpInstructions } from "./instructions/warp";
import { ZedInstructions } from "./instructions/zed";

export default function RemoteSetup() {
  return (
    <>
      <Prose>
        <h4 className="text-base font-semibold text-foreground">
          Path constraints
        </h4>
        <p>
          Restrict the session to a specific organization or project by adding
          them to the URL path. This ensures all skills operate within the
          specified scope.
        </p>
        <ul>
          <li>
            <code>/:organization</code> — Limit to one organization
          </li>
          <li>
            <code>/:organization/:project</code> — Limit to a specific project
          </li>
        </ul>
        <p className="text-sm text-muted-foreground">
          When using path constraints, some tools are automatically hidden:{" "}
          <code>find_organizations</code> is excluded with org constraints, and{" "}
          <code>find_projects</code> is excluded with project constraints.
        </p>
      </Prose>
    </>
  );
}

interface RemoteSetupTabsProps {
  selectedIde?: string;
  onIdeChange?: (ide: string) => void;
}

export function RemoteSetupTabs({
  selectedIde,
  onIdeChange,
}: RemoteSetupTabsProps) {
  return (
    <InstallTabs selectedTab={selectedIde} onTabChange={onIdeChange}>
      {/* Most used clients first; the long tail alphabetized. */}
      <Tab id="claude-code" title="Claude Code">
        <ClaudeCodeInstructions transport="cloud" />
      </Tab>

      <Tab id="codex-cli" title="Codex">
        <CodexCLIInstructions transport="cloud" />
      </Tab>

      <Tab id="grok-build" title="Grok Build">
        <GrokBuildInstructions transport="cloud" />
      </Tab>

      <Tab id="opencode" title="OpenCode">
        <OpenCodeInstructions transport="cloud" />
      </Tab>

      <Tab id="antigravity" title="Antigravity">
        <AntigravityInstructions transport="cloud" />
      </Tab>

      <Tab id="zed" title="Zed">
        <ZedInstructions transport="cloud" />
      </Tab>

      <Tab id="vscode" title="VSCode">
        <VSCodeInstructions transport="cloud" />
      </Tab>

      <Tab id="pi" title="Pi">
        <PiInstructions transport="cloud" />
      </Tab>

      <Tab id="amp" title="Amp">
        <AmpInstructions transport="cloud" />
      </Tab>

      <Tab id="fx" title="fx">
        <FxInstructions transport="cloud" />
      </Tab>

      <Tab id="warp" title="Warp">
        <WarpInstructions transport="cloud" />
      </Tab>
    </InstallTabs>
  );
}
