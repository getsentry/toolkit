import type { ReactElement, ReactNode } from "react";
import { usePhone } from "@/lib/use-phone.ts";
import { cn } from "@/lib/utils.ts";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  DrawerTrigger,
} from "./drawer.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./popover.tsx";

type ResponsivePopoverProps = {
  /** The button that opens it. It must accept a ref, like `Button`. */
  trigger: ReactElement;
  /** Names the popover and is the bottom sheet's heading. */
  title: string;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  align?: "start" | "center" | "end";
  collisionPadding?: number;
  /** Classes for the popover only. The bottom sheet sizes itself. */
  className?: string;
  /** Classes for the content box in both forms. */
  bodyClassName?: string;
};

/** A popover on wider screens and a bottom sheet on phones. */
export function ResponsivePopover({
  trigger,
  title,
  children,
  open,
  onOpenChange,
  align = "start",
  collisionPadding,
  className,
  bodyClassName,
}: ResponsivePopoverProps) {
  const phone = usePhone();
  // Left out when not given, so either form can manage its own open state.
  const control = {
    ...(open === undefined ? {} : { open }),
    ...(onOpenChange ? { onOpenChange } : {}),
  };
  if (phone) {
    return (
      <Drawer {...control}>
        <DrawerTrigger asChild>{trigger}</DrawerTrigger>
        <DrawerContent
          aria-label={title}
          className="pb-[max(0.5rem,env(safe-area-inset-bottom))]"
        >
          <DrawerTitle className="px-4 pt-1 pb-2 text-sm">{title}</DrawerTitle>
          <DrawerDescription className="sr-only">
            Swipe down or press Escape to close.
          </DrawerDescription>
          <div className={cn("min-h-0 overflow-auto px-2", bodyClassName)}>
            {children}
          </div>
        </DrawerContent>
      </Drawer>
    );
  }
  return (
    <Popover {...control}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align={align}
        collisionPadding={collisionPadding}
        aria-label={title}
        className={cn(bodyClassName, className)}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
