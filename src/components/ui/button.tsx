import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-md border border-transparent text-sm font-medium whitespace-nowrap outline-none disabled:cursor-not-allowed [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground enabled:hover:bg-primary-hover",
        ink: "bg-foreground text-background hover:opacity-90",
        destructive: "bg-destructive text-destructive-foreground hover:brightness-95",
        danger: "text-muted-foreground hover:bg-destructive/10 hover:text-danger-text",
        outline: "border-input bg-card text-foreground hover:border-ring/60 hover:bg-accent",
        secondary: "bg-secondary text-secondary-foreground hover:bg-accent",
        ghost: "text-muted-foreground hover:bg-accent hover:text-foreground",
        link: "text-selected-foreground hover:bg-selected",
      },
      size: {
        default: "h-(--control-height) px-4 has-[>svg]:px-3",
        sm: "h-(--action-height) gap-1.5 px-3 text-[13px] has-[>svg]:px-2.5",
        lg: "h-12 px-5 text-[15px] font-semibold",
        icon: "size-(--action-height) p-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant,
  size,
  asChild = false,
  title,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot : "button"

  return (
    <Comp
      data-slot="button"
      data-size={size ?? "default"}
      data-variant={variant ?? "default"}
      title={title ?? (size === "icon" ? props["aria-label"] : undefined)}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button }
