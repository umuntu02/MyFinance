"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type ConfirmDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** What will be affected (e.g. the row's label and amount). */
  children?: ReactNode;
  confirmLabel?: string;
  /** Replaces the default "you can undo for a few seconds" line. */
  description?: string;
  /** Destructive styling for the confirm button (default true). */
  destructive?: boolean;
  onConfirm: () => void;
};

// Confirmation before a destructive action. The confirm button is the
// destructive variant; Cancel has the initial focus so Enter never deletes.
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  children,
  confirmLabel,
  description,
  destructive = true,
  onConfirm,
}: ConfirmDialogProps) {
  const tc = useTranslations("common");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description ?? tc("deleteUndoHint")}</DialogDescription>
        </DialogHeader>
        {children && <div className="text-sm text-foreground">{children}</div>}
        <DialogFooter className="gap-2">
          <Button variant="outline" className="cursor-pointer" autoFocus onClick={() => onOpenChange(false)}>
            {tc("cancel")}
          </Button>
          <Button
            variant={destructive ? "destructive" : "default"}
            className="cursor-pointer"
            onClick={() => {
              onConfirm();
              onOpenChange(false);
            }}
          >
            {confirmLabel ?? tc("delete")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
