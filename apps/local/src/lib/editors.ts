/**
 * Editors that open a local file from a `<scheme>://file/<path>:<line>:<col>`
 * link. The first one is the default. Grok Build (formerly Cursor) and Devin
 * Desktop (formerly Windsurf) still register their old schemes.
 */
export const EDITORS = [
  { id: "grok-build", name: "Grok Build", scheme: "cursor" },
  { id: "vscode", name: "VS Code", scheme: "vscode" },
  { id: "zed", name: "Zed", scheme: "zed" },
  { id: "devin-desktop", name: "Devin Desktop", scheme: "windsurf" },
] as const;

export type Editor = (typeof EDITORS)[number];
export type EditorId = Editor["id"];

export const DEFAULT_EDITOR: EditorId = EDITORS[0].id;
export const EDITOR_STORAGE_KEY = "editor";

/** The saved editor, or the default when storage holds something unknown. */
export function editorById(id: unknown): Editor {
  return EDITORS.find((editor) => editor.id === id) ?? EDITORS[0];
}

/** A link that opens an absolute path in the editor, or undefined for other paths. */
export function editorHref(
  editor: Editor,
  path: string,
  line: number | undefined,
  column: number | undefined,
): string | undefined {
  if (!path.startsWith("/")) return undefined;
  const position =
    line === undefined
      ? ""
      : `:${line}${column === undefined ? "" : `:${column}`}`;
  return `${editor.scheme}://file${encodeURI(path).replace(/[#?]/g, encodeURIComponent)}${position}`;
}
