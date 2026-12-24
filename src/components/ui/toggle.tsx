"use client"

import { cva } from "class-variance-authority"

const toggleVariants = cva(
  "border-input text-muted-foreground inline-flex items-center justify-center gap-1.5 rounded-md border text-[13px] font-medium hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60 data-[state=on]:bg-selected data-[state=on]:text-selected-foreground data-[state=on]:hover:bg-selected [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 [&_svg]:shrink-0 whitespace-nowrap",
  {
    variants: {
      variant: {
        default: "bg-transparent",
        outline:
          "bg-transparent",
      },
      size: {
        default: "h-(--action-height) px-2.5",
        sm: "h-(--action-height) px-2",
        lg: "h-10 px-2.5 min-w-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

export { toggleVariants }
