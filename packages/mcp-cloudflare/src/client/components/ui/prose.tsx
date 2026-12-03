import { cn } from "@/client/lib/utils";

export function Prose({
  children,
  className,
  ...props
}: { children: React.ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "prose prose-invert prose-neutral max-w-none",
        "prose-a:font-medium prose-a:text-foreground prose-a:underline-offset-4",
        "prose-code:rounded prose-code:bg-muted prose-code:px-[0.3rem] prose-code:py-[0.2rem] prose-code:font-normal",
        "prose-code:before:content-none prose-code:after:content-none",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}
