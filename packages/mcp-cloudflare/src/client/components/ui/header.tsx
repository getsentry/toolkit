import type React from "react";
import { SentryIcon } from "./icons/sentry";
import { Github, PanelLeftClose } from "lucide-react";
import { Button } from "./button";
import { Badge } from "./badge";

interface HeaderProps {
  toggleChat?: (open: boolean) => void;
  isChatOpen?: boolean;
}

export const Header: React.FC<HeaderProps> = ({ toggleChat, isChatOpen }) => {
  return (
    <header className="sticky top-0 z-30 w-full border-b bg-background/80 backdrop-blur">
      <div className="container mx-auto flex h-14 items-center justify-between gap-4 px-4 sm:px-8">
        <div className="flex items-center gap-2">
          <SentryIcon className="size-6" />
          <span className="text-lg font-semibold tracking-tight whitespace-nowrap">
            Sentry MCP
          </span>
          <Badge variant="secondary">Beta</Badge>
        </div>
        <div
          className={`flex items-center gap-2 motion-safe:duration-300 [--offset:0] xl:[--offset:26.25rem] 2xl:[--offset:35.25rem] ${
            isChatOpen ? "xl:-translate-x-(--offset)" : ""
          }`}
        >
          <Button variant="ghost" asChild>
            <a
              href="https://github.com/getsentry/sentry-mcp"
              target="_blank"
              rel="noopener noreferrer"
            >
              <Github />
              <span className="max-sm:sr-only">GitHub</span>
            </a>
          </Button>
          {toggleChat && isChatOpen !== undefined && (
            <Button
              type="button"
              variant="outline"
              onClick={() => toggleChat(!isChatOpen)}
            >
              <PanelLeftClose />
              <span className="max-sm:sr-only">Live Demo</span>
            </Button>
          )}
        </div>
      </div>
    </header>
  );
};
