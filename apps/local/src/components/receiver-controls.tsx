import {
  EllipsisVertical,
  Radio,
  Settings,
  Trash2,
  Eraser,
  CircleStop,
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
  /** Why Delete captured events is unavailable, when there is no handler. */
  deleteUnavailableReason?: string | undefined;
  onDisconnect?: (() => void) | undefined;
  isClearing?: boolean;
  onCloseSession?: (() => void) | undefined;
  /** Why Stop capture is unavailable, when there is no handler. */
  stopUnavailableReason?: string | undefined;
  isClosingSession?: boolean;
};
type ReceiverControlsProps = CaptureActionProps & {
  connection: ConnectionPresentation;
  onOpenSettings?: ((trigger: HTMLButtonElement) => void) | undefined;
  onAddReceiver?: ((trigger: HTMLButtonElement) => void) | undefined;
  showStatusRole?: boolean;
  /** Hides the capture actions, such as while the viewer is still connecting. */
  hideCaptureActions?: boolean;
};
type ReceiverAction = {
  label: string;
  Icon: LucideIcon;
  onClick?: () => void;
  onOpenDialog?: (trigger: HTMLButtonElement) => void;
  disabled?: boolean;
  /** Shown instead of running the action, so the set of actions never changes. */
  unavailable?: string | undefined;
  destructive?: boolean;
};

/**
 * Every capture shows the same actions in the same order. One that does not
 * apply stays in place and says why, instead of disappearing.
 */
function captureActions({
  retainedItemCount,
  onClear,
  onDeleteCapturedEvents,
  deleteUnavailableReason,
  onDisconnect,
  isClearing = false,
  onCloseSession,
  stopUnavailableReason,
  isClosingSession = false,
}: CaptureActionProps): ReceiverAction[] {
  return [
    {
      label: "Clear view",
      Icon: Eraser,
      onClick: onClear,
      disabled: retainedItemCount === 0 || isClearing,
    },
    onDeleteCapturedEvents
      ? {
          label: "Delete captured events",
          Icon: Trash2,
          destructive: true,
          disabled: isClearing,
          onOpenDialog: onDeleteCapturedEvents,
        }
      : {
          label: "Delete captured events",
          Icon: Trash2,
          destructive: true,
          unavailable: deleteUnavailableReason ?? "Not available here.",
        },
    onCloseSession
      ? {
          label: "Stop capture",
          Icon: CircleStop,
          onClick: onCloseSession,
          disabled: isClosingSession || isClearing,
          destructive: true,
        }
      : {
          label: "Stop capture",
          Icon: CircleStop,
          destructive: true,
          unavailable: stopUnavailableReason ?? "Not available here.",
        },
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
          ({
            label,
            Icon,
            onClick,
            disabled,
            unavailable,
            destructive,
            onOpenDialog,
          }) => (
            <Tooltip key={label}>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={label}
                  disabled={disabled}
                  // aria-disabled keeps the tooltip that says why.
                  aria-disabled={unavailable ? true : undefined}
                  className={`size-8 ${unavailable ? "cursor-not-allowed opacity-40 hover:bg-transparent" : ""} ${destructive ? "text-destructive hover:bg-destructive/10 hover:text-destructive" : "text-muted-foreground"}`}
                  onClick={(event) => {
                    if (unavailable) return;
                    if (onOpenDialog) onOpenDialog(event.currentTarget);
                    else onClick?.();
                  }}
                >
                  <Icon className="size-4" aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="max-w-64">
                <p className="font-medium">{label}</p>
                {unavailable ? (
                  <p className="opacity-80">{unavailable}</p>
                ) : null}
              </TooltipContent>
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
  hideCaptureActions = false,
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
    ...(hideCaptureActions ? [] : captureActions(capture)),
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
          className="h-8 gap-1.5 px-2"
        >
          {showStatusRole ? (
            <output
              aria-label={connection.label}
              className={`size-2 rounded-full ${dotClass}`}
            />
          ) : null}
          <EllipsisVertical className="size-4" aria-hidden="true" />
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
          ({
            label,
            Icon,
            onClick,
            disabled,
            unavailable,
            destructive,
            onOpenDialog,
          }) => (
            <Button
              key={label}
              type="button"
              variant="ghost"
              disabled={disabled || Boolean(unavailable)}
              title={unavailable}
              className={`${unavailable ? "h-auto py-1.5" : "h-9"} w-full justify-start px-2 text-sm ${destructive ? "text-destructive hover:bg-destructive/10" : ""}`}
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
              <Icon
                className={`size-4 ${unavailable ? "mt-0.5 self-start" : ""}`}
                aria-hidden="true"
              />
              {unavailable ? (
                <span className="flex min-w-0 flex-col items-start text-left">
                  <span>{label}</span>
                  <span className="whitespace-normal text-xs text-muted-foreground">
                    {unavailable}
                  </span>
                </span>
              ) : (
                label
              )}
            </Button>
          ),
        )}
      </PopoverContent>
    </Popover>
  );
}
