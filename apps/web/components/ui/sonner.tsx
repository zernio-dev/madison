"use client";

import { Toaster as Sonner, toast } from "sonner";
import { buttonVariants } from "@/components/ui/button";
import { cardSurface } from "@/components/ui/card";
import { ErrorCircle, Info, SquareCheck, TriangleAlert } from "@/components/ui/icons";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/libs/design-system";

/**
 * Notices after an action (copied, saved, failed), stacked at the top in the middle, under the top bar, each as wide as
 * its text: at the bottom they would cover the chat's message box and its Send button. Each reads as one more card, and its icon says
 * what it is. Hovering the stack spreads it out. Raise them with `toast`.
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
        error: <ErrorCircle />,
        warning: <TriangleAlert />,
        info: <Info />,
        loading: <Spinner className="flex" />,
      }}
      toastOptions={{
        unstyled: true,
        classNames: {
          toast: cn(
            // The library sets the font of the system on the stack.
            "font-sans inset-x-0 min-[601px]:mx-auto flex w-max max-w-(--width) items-center gap-2 rounded-lg border py-2 pl-3 pr-2 text-sm shadow-md",
            "look-v2:shadow-(--shadow-md) [&_[data-icon]_svg]:size-4",
          ),
          content: "min-w-0 flex-1",
          title: "font-normal",
          description: "text-muted-foreground",
          icon: "relative flex size-4 shrink-0 items-center justify-center",
          default: cn(cardSurface, "text-foreground"),
          loading: cn(cardSurface, "text-foreground"),
          success: cn(cardSurface, "text-foreground"),
          error: cn(cardSurface, "text-foreground"),
          warning: cn(cardSurface, "text-foreground"),
          info: cn(cardSurface, "text-foreground"),
          actionButton: buttonVariants({ variant: "outline", size: "sm" }),
          cancelButton: buttonVariants({ variant: "ghost", size: "sm" }),
        },
      }}
    />
  );
}

export { toast };
