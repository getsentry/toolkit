import {
  Bug,
  CircleX,
  Info,
  OctagonX,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { logLevelTone } from "@/lib/log-level.ts";
import { Badge } from "./ui/badge.tsx";

const levelIcons: Record<string, LucideIcon> = {
  fatal: OctagonX,
  error: CircleX,
  warn: TriangleAlert,
  warning: TriangleAlert,
  info: Info,
  debug: Bug,
  trace: Bug,
};

/** The level as text with its own icon, so color is not the only cue. */
export function LogLevelBadge({ level }: { level: string }) {
  const tone = logLevelTone(level);
  const Icon = levelIcons[level.toLowerCase()];
  return (
    <Badge
      variant={
        tone === "danger"
          ? "destructive"
          : tone === "warning"
            ? "warning"
            : "default"
      }
      className={
        tone === "muted"
          ? "border-border bg-transparent text-muted-foreground"
          : undefined
      }
    >
      {Icon ? <Icon className="size-3" aria-hidden="true" /> : null}
      {level}
    </Badge>
  );
}
