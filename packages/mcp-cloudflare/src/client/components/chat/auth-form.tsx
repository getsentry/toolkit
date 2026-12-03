import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../ui/card";
import { AlertCircle } from "lucide-react";

import type { AuthFormProps } from "./types";

export function AuthForm({ authError, onOAuthLogin }: AuthFormProps) {
  return (
    <div className="sm:p-8 p-4 flex flex-col items-center">
      <div className="max-w-md w-full space-y-6">
        {/* Chat illustration - hidden on short screens */}
        <div className="hidden [@media(min-height:500px)]:block">
          <img
            src="/flow-transparent.png"
            alt="Flow"
            width={1536}
            height={1024}
            className="w-full select-none rounded-lg bg-violet-300"
            draggable={false}
          />
        </div>

        <Card>
          <CardHeader className="text-center">
            <CardTitle>
              <h1 className="text-2xl tracking-tight">Live MCP Demo</h1>
            </CardTitle>
            <CardDescription>
              Connect your Sentry account to test the Model Context Protocol
              with real data from your projects.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {authError && (
              <Alert variant="destructive">
                <AlertCircle />
                <AlertDescription>{authError}</AlertDescription>
              </Alert>
            )}
            <Button onClick={onOAuthLogin} className="w-full">
              Connect with Sentry
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
