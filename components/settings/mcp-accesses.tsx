"use client";

import { useEffect, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Bot, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { listMcpAccesses, revokeMcpAccess } from "@/app/actions/mcp-access";
import { useFormat } from "@/hooks/use-format";
import type { McpAccessInfo } from "@/lib/mcp/accesses";

// AI assistants allowed through the MCP server, with a Revoke button each.
export function McpAccesses() {
  const t = useTranslations("settings");
  const fmt = useFormat();
  const [list, setList] = useState<McpAccessInfo[] | null>(null);
  const [message, setMessage] = useState<"revoked" | "error" | null>(null);
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    listMcpAccesses().then(setList, () => setList([]));
  }, []);

  function revoke(clientId: string) {
    if (!window.confirm(t("mcpRevokeConfirm"))) return;
    setBusy(clientId);
    setMessage(null);
    startTransition(async () => {
      try {
        await revokeMcpAccess(clientId);
        setList(await listMcpAccesses());
        setMessage("revoked");
      } catch {
        setMessage("error");
      } finally {
        setBusy(null);
      }
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-muted-foreground">{t("mcpDesc")}</p>
      {list === null ? (
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      ) : list.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("mcpNone")}</p>
      ) : (
        <ul className="divide-y divide-border">
          {list.map((a) => (
            <li key={a.clientId} className="flex items-center gap-3 py-2.5">
              <Bot className="h-4 w-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-foreground">{a.name}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {[a.host, a.scopes.map((s) => t(s === "read" ? "mcpRead" : s === "write" ? "mcpWrite" : "mcpRules")).join(" + "), t("mcpSince", { date: fmt.date(a.since.slice(0, 10)) })]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <Button variant="outline" size="sm" disabled={pending} onClick={() => revoke(a.clientId)}>
                {busy === a.clientId && <Loader2 className="h-4 w-4 animate-spin" />}
                {t("mcpRevoke")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {message && (
        <p role="status" className={`text-xs ${message === "error" ? "text-destructive" : "text-muted-foreground"}`}>
          {t(message === "error" ? "mcpError" : "mcpRevoked")}
        </p>
      )}
    </div>
  );
}
