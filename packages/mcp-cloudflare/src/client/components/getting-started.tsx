import { useSearchParams } from "react-router-dom";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "./ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import CliSetup, { CliInstallSteps, CliSetupTabs } from "./fragments/cli-setup";
import RemoteSetup, { RemoteSetupTabs } from "./fragments/remote-setup";
import { Cloud, Terminal } from "lucide-react";

type Transport = "cloud" | "cli";

const TRANSPORTS: ReadonlyArray<{
  id: Transport;
  label: string;
  icon: React.ReactNode;
}> = [
  {
    id: "cloud",
    label: "Cloud",
    icon: <Cloud />,
  },
  { id: "cli", label: "CLI", icon: <Terminal /> },
];

function parseTransport(value: string | null): Transport {
  // The CLI flow replaced the npx stdio flow; keep old ?transport=stdio links working.
  return value === "cli" || value === "stdio" ? "cli" : "cloud";
}

// Renamed or replaced clients; keep their old ?ide= links working.
const LEGACY_IDES: Record<string, string> = {
  cursor: "grok-build",
  gemini: "antigravity",
};

function parseIde(value: string | null): string {
  if (!value) return "claude-code";
  return LEGACY_IDES[value] ?? value;
}

export default function Integration() {
  const [searchParams, setSearchParams] = useSearchParams();

  // Derive state from query params with defaults
  const transport = parseTransport(searchParams.get("transport"));
  const selectedIde = parseIde(searchParams.get("ide"));

  const updateParams = (updates: { transport?: Transport; ide?: string }) => {
    const newParams = new URLSearchParams(searchParams);
    if (updates.transport !== undefined) {
      newParams.set("transport", updates.transport);
    }
    if (updates.ide !== undefined) {
      newParams.set("ide", updates.ide);
    }
    setSearchParams(newParams, { replace: true });
  };

  const setSelectedIde = (ide: string) => updateParams({ ide });
  return (
    <section
      id="getting-started"
      className="mx-auto w-full max-w-3xl scroll-mt-20 p-4 sm:p-8"
    >
      <Card>
        <Tabs
          value={transport}
          onValueChange={(value) => {
            updateParams({ transport: parseTransport(value) });
            document
              .getElementById("getting-started")
              ?.scrollIntoView({ behavior: "smooth", block: "start" });
          }}
          className="gap-6"
        >
          <CardHeader>
            <CardTitle>
              <h2 className="text-xl tracking-tight">Installation</h2>
            </CardTitle>
            <CardDescription>
              Connect your MCP client to Sentry.
            </CardDescription>
            <CardAction>
              <TabsList>
                {TRANSPORTS.map(({ id, label, icon }) => (
                  <TabsTrigger key={id} value={id}>
                    {icon}
                    {label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </CardAction>
          </CardHeader>
          <TabsContent value="cloud">
            <CardContent className="flex flex-col gap-6">
              <RemoteSetupTabs
                selectedIde={selectedIde}
                onIdeChange={setSelectedIde}
              />
              <div className="border-t pt-6">
                <RemoteSetup />
              </div>
            </CardContent>
          </TabsContent>
          <TabsContent value="cli">
            <CardContent className="flex flex-col gap-6">
              <CliInstallSteps />
              <CliSetupTabs
                selectedIde={selectedIde}
                onIdeChange={setSelectedIde}
              />
              <div className="border-t pt-6">
                <CliSetup />
              </div>
            </CardContent>
          </TabsContent>
        </Tabs>
      </Card>
    </section>
  );
}
