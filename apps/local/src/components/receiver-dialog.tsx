import type { RefObject } from "react";
import { cn } from "@/lib/utils.ts";
import {
  ConnectionForm,
  type ConnectionPickerProps,
  RecentReceivers,
} from "./connection-landing.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog.tsx";

export function ReceiverDialog({
  open,
  onOpenChange,
  triggerRef,
  recentReceivers,
  onSelectRecent,
  onForgetRecent,
  ...form
}: ConnectionPickerProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
}) {
  const hasRecent = recentReceivers.length > 0;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          "max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl",
          hasRecent && "md:max-w-3xl",
        )}
        onCloseAutoFocus={(event) => {
          if (triggerRef.current?.isConnected) {
            event.preventDefault();
            triggerRef.current.focus();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>Switch receiver</DialogTitle>
          <DialogDescription>
            Paste a local /stream address or an HTTPS stream URL. Your current
            feed stays open while you connect.
          </DialogDescription>
        </DialogHeader>
        <div
          className={cn(
            "grid min-w-0 gap-5",
            hasRecent &&
              "md:grid-cols-[minmax(0,1fr)_minmax(0,18rem)] md:gap-6",
          )}
        >
          <ConnectionForm {...form} />
          {hasRecent ? (
            <div className="min-w-0 border-t pt-5 md:border-t-0 md:border-l md:pt-0 md:pl-6">
              <RecentReceivers
                recentReceivers={recentReceivers}
                onSelectRecent={onSelectRecent}
                onForgetRecent={onForgetRecent}
                disabled={form.isConnecting}
              />
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
