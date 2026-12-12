import {
  ChevronDown,
  Radio,
  Settings,
  Trash2,
  Eraser,
  X,
  Unplug,
  type LucideIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import type { ConnectionPresentation } from "@/lib/presentation.ts";
import { Button } from "./ui/button.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.tsx";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "./ui/tooltip.tsx";

/** What can be done to the capture itself, from the header or the mobile menu. */
export type CaptureActionProps = {
  retainedItemCount: number;
  onClear: () => void;
  onDeleteCapturedEvents?: ((trigger: HTMLButtonElement) => void) | undefined;
  onDisconnect?: (() => void) | undefined;
  isClearing?: boolean;
  onCloseSession?: (() => void) | undefined;
  isClosingSession?: boolean;
};
type ReceiverControlsProps = CaptureActionProps & {
  connection: ConnectionPresentation;
  onOpenSettings?: ((trigger: HTMLButtonElement) => void) | undefined;
  onAddReceiver?: ((trigger: HTMLButtonElement) => void) | undefined;
  showStatusRole?: boolean;
};
type ReceiverAction = {
  label: string;
  Icon: LucideIcon;
  onClick?: () => void;
  onOpenDialog?: (trigger: HTMLButtonElement) => void;
  disabled?: boolean;
  destructive?: boolean;
};

function captureActions({
  retainedItemCount,
  onClear,
  onDeleteCapturedEvents,
  onDisconnect,
  isClearing = false,
  onCloseSession,
  isClosingSession = false,
}: CaptureActionProps): ReceiverAction[] {
  return [
    {
      label: "Clear view",
      Icon: Eraser,
      onClick: onClear,
      disabled: retainedItemCount === 0 || isClearing,
    },
    ...(onDeleteCapturedEvents
      ? [
          {
            label: "Delete captured events",
            Icon: Trash2,
            destructive: true,
            disabled: isClearing,
            onOpenDialog: onDeleteCapturedEvents,
          },
        ]
      : []),
    ...(onCloseSession
      ? [
          {
            label: "Stop capture",
            Icon: X,
            onClick: onCloseSession,
            disabled: isClosingSession || isClearing,
            destructive: true,
          },
        ]
      : []),
    ...(onDisconnect
      ? [{ label: "Disconnect viewer", Icon: Unplug, onClick: onDisconnect }]
      : []),
  ];
}

/** Desktop capture actions sit in the capture header as labeled icon buttons. */
export function CaptureActionBar(props: CaptureActionProps) {
  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex shrink-0 items-center gap-0.5">
        {captureActions(props).map(
          ({ label, Icon, onClick, disabled, destructive, onOpenDialog }) => (
            <Tooltip key={label}>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={label}
                  disabled={disabled}
                  className={`size-8 ${destructive ? "text-destructive hover:bg-destructive/10 hover:text-destructive" : "text-muted-foreground"}`}
                  onClick={(event) => {
                    if (onOpenDialog) onOpenDialog(event.currentTarget);
                    else onClick?.();
                  }}
                >
                  <Icon className="size-4" aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{label}</TooltipContent>
            </Tooltip>
          ),
        )}
      </div>
    </TooltipProvider>
  );
}

/** Mobile receiver actions share the desktop dialogs and their focus behavior. */
export function ReceiverControls({
  connection,
  onOpenSettings,
  onAddReceiver,
  showStatusRole = true,
  ...capture
}: ReceiverControlsProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const openingDialog = useRef(false);
  const actions: ReceiverAction[] = [
    ...(onAddReceiver
      ? [
          {
            label: "Switch receiver",
            Icon: Radio,
            onOpenDialog: onAddReceiver,
          },
        ]
      : []),
    ...(onOpenSettings
      ? [
          {
            label: "Settings",
            Icon: Settings,
            onOpenDialog: onOpenSettings,
          },
        ]
      : []),
    ...captureActions(capture),
  ];
  const dotClass =
    connection.tone === "success"
      ? "bg-emerald-500"
      : connection.tone === "warning"
        ? "bg-amber-500"
        : "bg-muted-foreground";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant="outline"
          aria-label="Capture actions"
          title={connection.label}
          className="h-8 gap-2 px-2.5"
        >
          {showStatusRole ? (
            <output
              aria-label={connection.label}
              className={`size-2 rounded-full ${dotClass}`}
            />
          ) : null}
          <span>Capture actions</span>
          <ChevronDown
            className="size-3.5 text-muted-foreground"
            aria-hidden="true"
          />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="Capture actions"
        collisionPadding={12}
        className="w-56 max-w-[calc(100vw-1.5rem)] p-1"
        onCloseAutoFocus={(event) => {
          // The destination dialog owns focus when an action opens one.
          if (openingDialog.current) event.preventDefault();
          openingDialog.current = false;
        }}
      >
        {actions.map(
          ({ label, Icon, onClick, disabled, destructive, onOpenDialog }) => (
            <Button
              key={label}
              type="button"
              variant="ghost"
              disabled={disabled}
              className={`h-9 w-full justify-start px-2 text-sm ${destructive ? "text-destructive hover:bg-destructive/10" : ""}`}
              onClick={() => {
                openingDialog.current = Boolean(onOpenDialog);
                setOpen(false);
                if (onOpenDialog && triggerRef.current) {
                  onOpenDialog(triggerRef.current);
                } else {
                  onClick?.();
                }
              }}
            >
              <Icon className="size-4" aria-hidden="true" />
              {label}
            </Button>
          ),
        )}
      </PopoverContent>
    </Popover>
  );
}
