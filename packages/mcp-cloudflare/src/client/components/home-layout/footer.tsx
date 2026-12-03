import { SentryIcon } from "../ui/icons/sentry";

const LINKS = [
  { label: "GitHub", href: "https://github.com/getsentry/sentry-mcp" },
  { label: "Discord", href: "https://discord.com/invite/sentry" },
];

export default function Footer({ isChatOpen }: { isChatOpen: boolean }) {
  return (
    <footer
      className={`relative z-10 border-t bg-background motion-safe:duration-300 ${
        isChatOpen ? "xl:-translate-x-[calc(var(--x)/4)]" : ""
      }`}
    >
      <div className="container mx-auto flex flex-col gap-4 px-4 py-6 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-8">
        <div className="flex items-center gap-2 text-foreground">
          <SentryIcon className="size-5" />
          <span className="font-semibold tracking-tight">Sentry MCP</span>
        </div>
        <nav className="flex gap-4">
          {LINKS.map(({ label, href }) => (
            <a
              key={label}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-foreground hover:underline underline-offset-4"
            >
              {label}
            </a>
          ))}
        </nav>
        <p>
          © {new Date().getFullYear()} Functional Software, Inc. (d.b.a.
          Sentry). All rights reserved.
        </p>
      </div>
    </footer>
  );
}
