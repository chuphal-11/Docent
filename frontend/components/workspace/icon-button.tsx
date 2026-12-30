"use client";

import { forwardRef, type ReactNode } from "react";

import { Button, type ButtonProps } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

interface IconButtonProps extends Omit<ButtonProps, "children"> {
  /** Accessible name, also shown as the tooltip. */
  label: string;
  /** Optional shortcut hint shown in the tooltip, e.g. "⌘K". */
  shortcut?: string;
  side?: "top" | "right" | "bottom" | "left";
  children: ReactNode;
}

/** Icon-only button with an accessible label and a matching tooltip. 44px on touch screens. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, shortcut, side = "top", className, variant = "ghost", children, ...props },
  ref,
) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          ref={ref}
          type="button"
          variant={variant}
          size="icon"
          aria-label={label}
          className={cn("size-9 shrink-0 coarse:size-11", className)}
          {...props}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side={side} className="flex items-center gap-2">
        {label}
        {shortcut && <kbd className="font-sans text-[11px] opacity-80">{shortcut}</kbd>}
      </TooltipContent>
    </Tooltip>
  );
});
