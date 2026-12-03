import * as React from "react";
import { AmpIcon } from "../ui/icons/amp";
import { AntigravityIcon } from "../ui/icons/antigravity";
import { ClaudeIcon } from "../ui/icons/claude";
import { CodexIcon } from "../ui/icons/codex";
import { FxIcon } from "../ui/icons/fx";
import { GrokIcon } from "../ui/icons/grok";
import { OpenCodeIcon } from "../ui/icons/opencode";
import { PiIcon } from "../ui/icons/pi";
import { VSCodeIcon } from "../ui/icons/vscode";
import { WarpIcon } from "../ui/icons/warp";
import { ZedIcon } from "../ui/icons/zed";
import { Prose } from "../ui/prose";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";

export type TabProps = {
  id: string;
  title: string;
  children: React.ReactNode;
};

/** Declares one client tab; InstallTabs reads its props. */
export function Tab(_props: TabProps) {
  return null;
}

export default function InstallTabs({
  children,
  selectedTab,
  onTabChange,
}: {
  children: React.ReactNode;
  selectedTab?: string | undefined;
  onTabChange?: ((tabId: string) => void) | undefined;
}) {
  const items = React.Children.toArray(children)
    .filter(React.isValidElement<TabProps>)
    .map((child) => child.props);
  const value = items.some((item) => item.id === selectedTab)
    ? selectedTab
    : items[0]?.id;

  return (
    <Tabs value={value} onValueChange={onTabChange} className="gap-4">
      {/* Eleven clients do not fit one row, so the list wraps. */}
      <TabsList className="h-auto flex-wrap justify-start">
        {items.map(({ id, title }) => (
          <TabsTrigger
            key={id}
            value={id}
            aria-label={title}
            className="group flex-none"
          >
            {iconsByID[id]}
            <span className="max-md:group-data-[state=inactive]:sr-only">
              {title}
            </span>
          </TabsTrigger>
        ))}
      </TabsList>
      {items.map(({ id, children: panel }) => (
        <TabsContent key={id} value={id}>
          <Prose>{panel}</Prose>
        </TabsContent>
      ))}
    </Tabs>
  );
}

const iconsByID: Record<string, React.ReactNode> = {
  amp: <AmpIcon />,
  antigravity: <AntigravityIcon />,
  "claude-code": <ClaudeIcon />,
  "codex-cli": <CodexIcon />,
  fx: <FxIcon />,
  "grok-build": <GrokIcon />,
  opencode: <OpenCodeIcon />,
  pi: <PiIcon />,
  vscode: <VSCodeIcon />,
  warp: <WarpIcon />,
  zed: <ZedIcon />,
};
