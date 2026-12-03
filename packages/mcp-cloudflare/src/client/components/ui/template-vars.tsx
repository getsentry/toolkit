import { Badge } from "./badge";
interface TemplateVarsProps {
  variables?: readonly string[] | null;
  title?: string;
}

/**
 * Renders a standardized Parameters box for template variables.
 */
export default function TemplateVars({
  variables,
  title = "Parameters",
}: TemplateVarsProps) {
  const vars = variables ?? [];
  if (vars.length === 0) return null;

  return (
    <section className="rounded-md border border-border bg-muted p-3">
      <div className="text-xs uppercase tracking-wide text-muted-foreground mb-2">
        {title}
      </div>
      <div className="flex flex-wrap gap-2">
        {vars.map((v) => (
          <Badge key={v} variant="outline" className="font-mono">
            {v}
          </Badge>
        ))}
      </div>
    </section>
  );
}
