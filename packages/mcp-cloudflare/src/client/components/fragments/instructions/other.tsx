import { CLI_MCP_ARGS, CLI_MCP_COMMAND } from "../../../../constants";
import CodeSnippet from "../../ui/code-snippet";

interface OtherInstructionsProps {
  transport: "cloud" | "cli";
}

/** Setup for any MCP client without its own tab. */
export function OtherInstructions({ transport }: OtherInstructionsProps) {
  if (transport === "cloud") {
    const endpoint = new URL("/mcp", window.location.href).href;
    return (
      <>
        <ol>
          <li>
            Add a remote (HTTP) MCP server named <strong>sentry</strong> with
            this URL:
            <CodeSnippet noMargin snippet={endpoint} />
          </li>
          <li>
            Most clients that read JSON config take it in this shape. The key
            for the URL varies by client, so check its MCP docs:
            <CodeSnippet
              noMargin
              snippet={JSON.stringify(
                { mcpServers: { sentry: { url: endpoint } } },
                undefined,
                2,
              )}
            />
          </li>
          <li>
            On first use, your client opens a browser to connect your Sentry
            account with OAuth. There is no token to paste.
          </li>
        </ol>
      </>
    );
  }

  return (
    <>
      <ol>
        <li>
          Add a stdio MCP server named <strong>sentry</strong> that runs the
          command above. Most clients that read JSON config take it in this
          shape:
          <CodeSnippet
            noMargin
            snippet={JSON.stringify(
              {
                mcpServers: {
                  sentry: { command: CLI_MCP_COMMAND, args: CLI_MCP_ARGS },
                },
              },
              undefined,
              2,
            )}
          />
        </li>
        <li>
          Restart your client. The server uses your Sentry CLI login, so there
          is no token to paste.
        </li>
      </ol>
    </>
  );
}
