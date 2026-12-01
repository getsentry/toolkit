import { CLI_MCP_ARGS, CLI_MCP_COMMAND } from "../../../../constants";
import CodeSnippet from "../../ui/code-snippet";
import { Button } from "../../ui/button";
import { KeyIcon } from "../../ui/key-icon";
import { KeyWord } from "../../ui/key-word";
import { getGrokBuildDeepLink } from "../../../../client/utils";

interface GrokBuildInstructionsProps {
  transport: "cloud" | "cli";
}

export function GrokBuildInstructions({
  transport,
}: GrokBuildInstructionsProps) {
  if (transport === "cloud") {
    const endpoint = new URL("/mcp", window.location.href).href;
    const sentryMCPConfig = {
      url: endpoint,
    };
    return (
      <>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            window.location.href = getGrokBuildDeepLink(endpoint);
          }}
          className="mt-2 mb-2 bg-violet-300 text-black hover:bg-violet-400 hover:text-black"
        >
          Install in Grok Build
        </Button>
        <ol>
          <li>
            Or manually:{" "}
            <strong>
              <KeyIcon>⌘</KeyIcon> + <KeyWord>Shift</KeyWord> +{" "}
              <KeyIcon>J</KeyIcon>
            </strong>{" "}
            to open Grok Build Settings.
          </li>
          <li>
            Select <strong>Skills and Integrations</strong>.
          </li>
          <li>
            Select <strong>New MCP Server</strong>.
          </li>
          <li>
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
          <li>
            Optional: To use the server in the Grok Build TUI (<code>grok</code>
            ), add it there:
            <CodeSnippet
              noMargin
              snippet={`grok mcp add --transport http sentry ${endpoint}`}
            />
          </li>
        </ol>
      </>
    );
  }

  return (
    <>
      <ol>
        <li>
          <strong>
            <KeyIcon>⌘</KeyIcon> + <KeyWord>Shift</KeyWord> +{" "}
            <KeyIcon>J</KeyIcon>
          </strong>{" "}
          to open Grok Build Settings.
        </li>
        <li>
          Select <strong>Skills and Integrations</strong>.
        </li>
        <li>
          Select <strong>New MCP Server</strong>.
        </li>
        <li>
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
      </ol>
    </>
  );
}
