import { useLocalStorage } from "@uidotdev/usehooks";
import { Check, ChevronDown } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.tsx";
import {
  DEFAULT_EDITOR,
  EDITOR_STORAGE_KEY,
  EDITORS,
  editorById,
  editorHref,
} from "@/lib/editors.ts";

const segment =
  "inline-flex h-7 items-center border border-input bg-background text-xs font-medium outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring";

/** Opens a file in the preferred editor; picking another editor makes it the default. */
export function OpenInEditor({
  path,
  line,
  column,
}: {
  path: string;
  line?: number | undefined;
  column?: number | undefined;
}) {
  const [savedEditor, setSavedEditor] = useLocalStorage<string>(
    EDITOR_STORAGE_KEY,
    DEFAULT_EDITOR,
  );
  const editor = editorById(savedEditor);
  const href = editorHref(editor, path, line, column);
  if (!href) return null;

  return (
    <div className="flex shrink-0">
      <a href={href} className={`${segment} rounded-l-md px-2.5`}>
        Open in {editor.name}
      </a>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label="Choose editor"
          className={`${segment} -ml-px rounded-r-md px-1.5`}
        >
          <ChevronDown className="size-3.5" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {EDITORS.map((option) => (
            <DropdownMenuItem key={option.id} asChild>
              <a
                href={editorHref(option, path, line, column)}
                onClick={() => setSavedEditor(option.id)}
              >
                <Check
                  aria-hidden="true"
                  className={`size-3.5 ${option.id === editor.id ? "" : "invisible"}`}
                />
                {option.name}
              </a>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
