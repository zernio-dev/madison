"use client";

import { Toaster as Sonner, toast } from "sonner";
import { buttonVariants } from "@/components/ui/button";
import { cardSurface } from "@/components/ui/card";
import { AlertCircle, Info, SquareCheck, TriangleAlert } from "@/components/ui/icons";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/libs/design-system";

/**
 * Notices after an action (copied, saved, failed), stacked at the top in the middle, under the top bar, each as wide as
 * its text: at the bottom they would cover the chat's message box and its Send button. A toned one is tinted like a `StatusPill` of its tone, without a stroke; a plain or
 * loading one reads as one more card. Hovering the stack spreads it out. Raise them with `toast`.
 */
export function Toaster() {
  return (
    <Sonner
      position="top-center"
      // Under the top bar (`TopBarFrame`): 56px high, 48px on a phone.
      offset={{ top: 64 }}
      mobileOffset={{ top: 56 }}
      duration={3000}
      gap={8}
      icons={{
        success: <SquareCheck />,
        error: <AlertCircle />,
        warning: <TriangleAlert />,
        info: <Info />,
        loading: <Spinner className="flex" />,
      }}
      toastOptions={{
        unstyled: true,
        classNames: {
          toast: cn(
            "inset-x-0 min-[601px]:mx-auto flex w-max max-w-(--width) items-center gap-2 rounded-lg border py-2 pl-3 pr-2 text-sm shadow-md",
            "look-v2:shadow-(--shadow-md) [&_[data-icon]_svg]:size-4",
          ),
          content: "min-w-0 flex-1",
          title: "font-normal",
          description: "text-muted-foreground",
          icon: "relative flex size-4 shrink-0 items-center justify-center",
          default: cn(cardSurface, "text-foreground"),
          loading: cn(cardSurface, "text-foreground"),
          success: "border-transparent bg-success-subtle text-success",
          error: "border-transparent bg-danger-subtle text-danger",
          warning: "border-transparent bg-warning-subtle text-warning",
          info: "border-transparent bg-info-subtle text-info",
          actionButton: buttonVariants({ variant: "outline", size: "sm" }),
          cancelButton: buttonVariants({ variant: "ghost", size: "sm" }),
        },
      }}
    />
  );
}

export { toast };
