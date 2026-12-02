import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { AlertCircle } from "lucide-react";

import type { AuthFormProps } from "./types";

export function AuthForm({ authError, onOAuthLogin }: AuthFormProps) {
  return (
    <div className="sm:p-8 p-4 flex flex-col items-center">
      <div className="max-w-md w-full space-y-6">
        {/* Chat illustration - hidden on short screens */}
        <div className=" hidden [@media(min-height:500px)]:block">
          <img
            src="/flow-transparent.png"
            alt="Flow"
            width={1536}
            height={1024}
            className="w-full mb-6 bg-violet-300 rounded-xl select-none"
            draggable={false}
          />
        </div>

        <div className="text-center space-y-2">
          <h1 className="text-2xl font-bold">Live MCP Demo</h1>
          <p className="">
            Connect your Sentry account to test the Model Context Protocol with
            real data from your projects.
          </p>
        </div>

        <div className="space-y-4">
          {authError && (
            <Alert variant="destructive">
              <AlertCircle />
              <AlertDescription>{authError}</AlertDescription>
            </Alert>
          )}

          <Button onClick={onOAuthLogin} className="w-full rounded-xl">
            Connect with Sentry
          </Button>
        </div>
      </div>
    </div>
  );
}
