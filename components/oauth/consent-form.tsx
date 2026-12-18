"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";

import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { AuthCard } from "@/components/auth/auth-card";

export function ConsentInvalid() {
  const t = useTranslations("oauthConsent");
  return (
    <AuthCard title={t("invalidTitle")} subtitle="" footer={null}>
      <p className="text-sm text-muted-foreground">{t("invalid")}</p>
    </AuthCard>
  );
}

export function ConsentForm({
  clientName,
  clientHost,
  redirectHost,
  email,
  requested,
}: {
  clientName: string;
  clientHost: string | null;
  redirectHost: string | null;
  email: string;
  requested: string[];
}) {
  const t = useTranslations("oauthConsent");
  // `write` and `rules` are never granted unless the user ticks them; `rules`
  // (adding categorisation rules) only goes with `write`.
  const [write, setWrite] = useState(false);
  const [rules, setRules] = useState(false);
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null);
  const [error, setError] = useState(false);
  const canWrite = requested.includes("write");
  const canRules = canWrite && requested.includes("rules");

  async function decide(accept: boolean) {
    setBusy(accept ? "allow" : "deny");
    setError(false);
    const scope = requested
      .filter((s) => s === "read" || s === "offline_access" || (s === "write" && write) || (s === "rules" && write && rules))
      .join(" ");
    // On success Better Auth sends the browser back to the assistant.
    const { error: failed } = await authClient.oauth2.consent({ accept, ...(accept ? { scope } : {}) });
    if (failed) {
      setError(true);
      setBusy(null);
    }
  }

  return (
    <AuthCard title={t("title", { client: clientName })} subtitle={t("subtitle")} footer={t("labelsNote")}>
      <dl className="mb-4 space-y-1 text-sm">
        {clientHost && (
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{t("client")}</dt>
            <dd className="truncate font-medium text-foreground">{clientHost}</dd>
          </div>
        )}
        {redirectHost && (
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{t("redirect")}</dt>
            <dd className="truncate font-medium text-foreground">{redirectHost}</dd>
          </div>
        )}
        <p className="pt-1 text-xs text-muted-foreground">{t("signedInAs", { email })}</p>
      </dl>

      <p className="mb-2 text-sm font-medium text-foreground">{t("scopesTitle")}</p>
      <ul className="mb-5 space-y-3">
        <li className="flex items-start gap-3">
          <input id="scope-read" type="checkbox" checked disabled className="mt-1 h-4 w-4 accent-primary" />
          <label htmlFor="scope-read" className="text-sm">
            <span className="text-foreground">{t("scopeRead")}</span>
            <span className="block text-xs text-muted-foreground">{t("scopeReadHint")}</span>
          </label>
        </li>
        {canWrite && (
          <li className="flex items-start gap-3">
            <input
              id="scope-write"
              type="checkbox"
              checked={write}
              onChange={(e) => {
                setWrite(e.target.checked);
                if (!e.target.checked) setRules(false);
              }}
              className="mt-1 h-4 w-4 accent-primary"
            />
            <label htmlFor="scope-write" className="text-sm">
              <span className="text-foreground">{t("scopeWrite")}</span>
              <span className="block text-xs text-muted-foreground">{t("scopeWriteHint")}</span>
            </label>
          </li>
        )}
        {canRules && (
          <li className="flex items-start gap-3">
            <input
              id="scope-rules"
              type="checkbox"
              checked={rules}
              disabled={!write}
              onChange={(e) => setRules(e.target.checked)}
              className="mt-1 h-4 w-4 accent-primary"
            />
            <label htmlFor="scope-rules" className={`text-sm ${write ? "" : "opacity-60"}`}>
              <span className="text-foreground">{t("scopeRules")}</span>
              <span className="block text-xs text-muted-foreground">{t("scopeRulesHint")}</span>
            </label>
          </li>
        )}
      </ul>

      {error && (
        <p role="alert" className="mb-3 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {t("error")}
        </p>
      )}

      <div className="flex gap-2">
        <Button type="button" variant="outline" className="h-10 flex-1" disabled={busy !== null} onClick={() => decide(false)}>
          {busy === "deny" && <Loader2 className="h-4 w-4 animate-spin" />}
          {t("deny")}
        </Button>
        <Button type="button" className="h-10 flex-1" disabled={busy !== null} onClick={() => decide(true)}>
          {busy === "allow" && <Loader2 className="h-4 w-4 animate-spin" />}
          {busy === "allow" ? t("submitting") : t("allow")}
        </Button>
      </div>
    </AuthCard>
  );
}
