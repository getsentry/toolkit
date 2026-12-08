import { CLI_MCP_ARGS, CLI_MCP_COMMAND } from "../../../../constants";
import { Link } from "../../ui/base";
import CodeSnippet from "../../ui/code-snippet";

interface AntigravityInstructionsProps {
  transport: "cloud" | "cli";
}

export function AntigravityInstructions({
  transport,
}: AntigravityInstructionsProps) {
  const sentryMCPConfig =
    transport === "cloud"
      ? { serverUrl: new URL("/mcp", window.location.href).href }
      : { command: CLI_MCP_COMMAND, args: CLI_MCP_ARGS };

  return (
    <>
      <ol>
        <li>
          In the Antigravity IDE, click <strong>…</strong> at the top of the
          agent side panel and select <strong>MCP Servers</strong>.
        </li>
        <li>
          Select <strong>Manage MCP Servers</strong>, then{" "}
          <strong>View raw config</strong>. In the Antigravity CLI, edit{" "}
          <code>~/.gemini/config/mcp_config.json</code> directly.
        </li>
        <li>
          Add the Sentry server:
          <CodeSnippet
            noMargin
            snippet={JSON.stringify(
              {
                mcpServers: {
                  sentry: sentryMCPConfig,
                },
              },
              undefined,
              2,
            )}
          />
        </li>
        {transport === "cloud" ? (
          <li>
            Click <strong>Authenticate</strong> next to the Sentry server to
            connect your Sentry account.
          </li>
        ) : (
          <li>
            Restart Antigravity. The server uses your Sentry CLI login, so there
            is no token to paste.
          </li>
        )}
      </ol>
      <p>
        <small>
          For more details, see the{" "}
          <Link href="https://antigravity.google/docs/mcp">
            Antigravity MCP documentation
          </Link>
          .
        </small>
      </p>
    </>
  );
}
