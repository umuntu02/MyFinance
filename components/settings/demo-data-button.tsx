"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { CheckCircle2, Database, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { loadDemoDataAction } from "@/app/(app)/settings/actions";
import { useFinanceStore } from "@/store/useFinanceStore";

type Status = "idle" | "done" | "error" | "notEmpty";

export function DemoDataButton() {
  const t = useTranslations("settings");
  const hydrate = useFinanceStore((s) => s.hydrate);
  // Demo data is only offered on an empty account: it must never sit next to
  // (or replace) real records. The server enforces the same rule.
  const hasData = useFinanceStore(
    (s) => s.incomes.length + s.expenses.length + s.savingsGoals.length > 0,
  );
  const [isPending, startTransition] = useTransition();
  const [status, setStatus] = useState<Status>("idle");

  function onClick() {
    setStatus("idle");
    startTransition(async () => {
      const res = await loadDemoDataAction();
      if (res.ok) {
        // Reflect the freshly-seeded data in the client cache immediately.
        hydrate(res.data);
        setStatus("done");
      } else {
        setStatus(res.reason === "NOT_EMPTY" ? "notEmpty" : "error");
      }
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <Button
        onClick={onClick}
        disabled={isPending || hasData}
        variant="outline"
        size="lg"
        className="h-9 w-full sm:w-auto"
      >
        {isPending ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <Database className="h-4 w-4" />
        )}
        {isPending ? t("loadingDemo") : t("loadDemoAction")}
      </Button>

      {status === "done" && (
        <p className="flex items-center gap-1.5 text-sm text-income">
          <CheckCircle2 className="h-4 w-4" />
          {t("demoLoaded")}
        </p>
      )}
      {(hasData || status === "notEmpty") && status !== "done" && (
        <p className="text-sm text-muted-foreground">{t("demoNotEmpty")}</p>
      )}
      {status === "error" && (
        <p className="text-sm text-destructive">{t("demoError")}</p>
      )}
    </div>
  );
}
