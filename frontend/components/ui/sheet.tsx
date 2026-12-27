"use client";
import { Dialog } from "radix-ui";
import { X } from "lucide-react";
import { cn } from "@/lib/cn";

/** Side panel in the shadcn/ui style, on Radix. */
export function Sheet({ open, onClose, title, description, children, wide }: { open: boolean; onClose: () => void; title: string; description?: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/25 animate-[fade_.2s_both]" />
        <Dialog.Content aria-describedby={undefined} tabIndex={-1} onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).focus(); }} className={cn("fixed inset-y-0 right-0 z-50 flex w-full flex-col bg-card shadow-[-12px_0_40px_rgb(23_33_43/.14)] outline-none animate-[slide-in_.26s_var(--ease-out)_both]", wide ? "max-w-[760px]" : "max-w-[480px]")}>
          <header className="flex items-start gap-3 border-b px-5 py-3.5">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-base font-semibold tracking-tight">{title}</Dialog.Title>
              {description && <p className="text-[13px] text-mute">{description}</p>}
            </div>
            <Dialog.Close className="btn btn-quiet -mr-2 w-9 px-0" aria-label="Close"><X size={18} /></Dialog.Close>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
