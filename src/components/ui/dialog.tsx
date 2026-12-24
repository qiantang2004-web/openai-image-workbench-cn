"use client"

import * as React from "react"
import * as DialogPrimitive from "@radix-ui/react-dialog"
import { XIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/50",
        className
      )}
      {...props}
    />
  )
}

function DialogContent({
  className,
  children,
  onOpenAutoFocus,
  onCloseAutoFocus,
  closeDisabled = false,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & { closeDisabled?: boolean }) {
  const openerRef = React.useRef<HTMLElement | null>(null)

  function canRestoreFocus(element: HTMLElement | null): element is HTMLElement {
    return !!element &&
      element.isConnected &&
      !element.matches(":disabled, [aria-disabled='true']") &&
      !element.closest("[inert], [hidden], [aria-hidden='true']") &&
      element.getClientRects().length > 0 &&
      getComputedStyle(element).visibility === "visible"
  }

  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          "bg-background data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 fixed top-[50%] left-[50%] z-50 grid w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 rounded-lg border p-6 shadow-lg duration-200 sm:max-w-lg",
          className
        )}
        {...props}
        onOpenAutoFocus={(event) => {
          const content = event.currentTarget as HTMLElement
          const active = document.activeElement
          // StrictMode may run the mount callback again after focus entered this dialog.
          if (!content.contains(active)) {
            openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null
          }
          onOpenAutoFocus?.(event)
        }}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event)
          if (event.defaultPrevented) return
          // Radix otherwise restores only its DialogTrigger, which controlled dialogs may not have.
          event.preventDefault()
          const content = event.currentTarget as HTMLElement
          if (content.isConnected && content.dataset.state === "open") return

          const opener = openerRef.current
          const active = document.activeElement
          if (
            active instanceof HTMLElement && active !== document.body &&
            !content.contains(active) && canRestoreFocus(active)
          ) return

          // A sibling dialog may be opening before its autofocus callback has run.
          // An open parent containing the original opener is safe for nested dialogs.
          const otherDialogs = document.querySelectorAll<HTMLElement>("[data-slot='dialog-content'][data-state='open']")
          if (Array.from(otherDialogs).some((dialog) => dialog !== content && !dialog.contains(opener))) return
          if (canRestoreFocus(opener)) opener.focus({ preventScroll: true })
        }}
      >
        {children}
        <Button asChild variant="ghost" size="icon" className="absolute top-2 right-2 sm:top-3 sm:right-3" title="关闭（Esc）" data-dialog-close>
          <DialogPrimitive.Close disabled={closeDisabled}>
            <XIcon />
            <span className="sr-only">关闭</span>
          </DialogPrimitive.Close>
        </Button>
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2 pr-10 text-left", className)}
      {...props}
    />
  )
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    />
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-lg leading-none font-semibold", className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-muted-foreground text-sm", className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
}
