"use client";

import { useState } from "react";
import { Check, Loader2, Mail, UserMinus, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { useFinanceStore } from "@/store/useFinanceStore";
import { acceptInvite, declineInvite, leaveCouple, sendInvite, updateMyShares } from "@/app/actions/couple";
import { NO_SHARES } from "@/lib/couple";
import { SectionCard } from "@/components/shared/section-card";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ShareChoices, SharesSummary } from "@/components/couple/share-choices";
import type { CoupleShares } from "@/types";

// ─────────────────────────────────────────────────────────────────────────────
// Couple space management (phase 4), on /couple and in the settings:
// invite by e-mail with my choices, answer an invitation (same questions
// before accepting), change my choices, cancel or leave.
// ─────────────────────────────────────────────────────────────────────────────

function ReceivedInvite({ invite }: { invite: { id: string; inviterName: string; inviterShares: CoupleShares } }) {
  const t = useTranslations("couple");
  const tc = useTranslations("common");
  const setCouple = useFinanceStore((s) => s.setCouple);
  const [shares, setShares] = useState<CoupleShares>(NO_SHARES);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function run(fn: () => ReturnType<typeof declineInvite>) {
    setBusy(true);
    setError(false);
    try {
      setCouple(await fn());
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 rounded-xl border border-primary/30 bg-primary/5 p-4">
      <div>
        <p className="font-medium">{t("receivedFrom", { name: invite.inviterName })}</p>
        <p className="mt-1 text-xs text-muted-foreground">{t("theyShare", { name: invite.inviterName })}</p>
        <SharesSummary shares={invite.inviterShares} />
      </div>
      <ShareChoices value={shares} onChange={setShares} idPrefix={`inv-${invite.id}`} />
      <p className="text-xs text-muted-foreground">{t("changeLater")}</p>
      {error && <p className="text-sm text-destructive">{tc("errorGeneric")}</p>}
      <div className="flex gap-2">
        <Button size="sm" className="gap-1 cursor-pointer" disabled={busy} onClick={() => run(() => acceptInvite(invite.id, shares))}>
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
          {t("accept")}
        </Button>
        <Button size="sm" variant="outline" className="gap-1 cursor-pointer" disabled={busy} onClick={() => run(() => declineInvite(invite.id))}>
          <X className="h-3.5 w-3.5" />
          {t("decline")}
        </Button>
      </div>
    </div>
  );
}

export function CoupleManager() {
  const t = useTranslations("couple");
  const tc = useTranslations("common");
  const couple = useFinanceStore((s) => s.couple);
  const setCouple = useFinanceStore((s) => s.setCouple);

  const [email, setEmail] = useState("");
  const [shares, setShares] = useState<CoupleShares>(NO_SHARES);
  const [myShares, setMyShares] = useState<CoupleShares | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<"" | "sent" | "saved" | "error" | "self" | "invalid">("");
  const [confirmLeave, setConfirmLeave] = useState(false);

  const link = couple.link;
  const editing = myShares ?? link?.myShares ?? NO_SHARES;

  async function invite() {
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setMessage("invalid");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      setCouple(await sendInvite(email.trim(), shares));
      setMessage("sent");
    } catch (e) {
      setMessage(e instanceof Error && e.message.includes("SELF_INVITE") ? "self" : "error");
    } finally {
      setBusy(false);
    }
  }

  async function saveShares() {
    setBusy(true);
    setMessage("");
    try {
      setCouple(await updateMyShares(editing));
      setMyShares(null);
      setMessage("saved");
    } catch {
      setMessage("error");
    } finally {
      setBusy(false);
    }
  }

  async function leave() {
    setBusy(true);
    try {
      setCouple(await leaveCouple());
      setMessage("");
    } catch {
      setMessage("error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SectionCard title={t("manageTitle")}>
      <div className="space-y-4">
        {!link && couple.received.map((inv) => <ReceivedInvite key={inv.id} invite={inv} />)}

        {!link && (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">{t("inviteIntro")}</p>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground" htmlFor="couple-email">{t("partnerEmail")}</label>
              <Input id="couple-email" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="nom@exemple.fr" />
            </div>
            <ShareChoices value={shares} onChange={setShares} idPrefix="send" />
            <Button className="gap-2 cursor-pointer" disabled={busy || !email.trim()} onClick={invite}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
              {t("sendInvite")}
            </Button>
          </div>
        )}

        {link && link.status === "pending" && (
          <div className="space-y-2">
            <p className="text-sm">{t("pendingSent", { email: link.inviteeEmail ?? "" })}</p>
            <p className="text-xs text-muted-foreground">{t("pendingNote")}</p>
          </div>
        )}

        {link && link.status === "accepted" && (
          <p className="text-sm">{t("linkedWith", { name: link.partnerName ?? "" })}</p>
        )}

        {link && (
          <div className="space-y-3 border-t border-border pt-4">
            <ShareChoices value={editing} onChange={setMyShares} idPrefix="mine" />
            <div className="flex flex-wrap gap-2">
              <Button size="sm" className="cursor-pointer" disabled={busy || myShares === null} onClick={saveShares}>
                {tc("save")}
              </Button>
              <Button size="sm" variant="outline" className="gap-1 cursor-pointer text-expense hover:text-expense" disabled={busy} onClick={() => setConfirmLeave(true)}>
                <UserMinus className="h-3.5 w-3.5" />
                {link.status === "pending" ? t("cancelInvite") : t("leave")}
              </Button>
            </div>
          </div>
        )}

        {message === "sent" && <p className="text-sm text-income">{t("sentNote")}</p>}
        {message === "saved" && <p className="text-sm text-income">{t("saved")}</p>}
        {message === "self" && <p className="text-sm text-destructive">{t("selfInvite")}</p>}
        {message === "invalid" && <p className="text-sm text-destructive">{t("invalidEmail")}</p>}
        {message === "error" && <p className="text-sm text-destructive">{tc("errorGeneric")}</p>}
      </div>

      <ConfirmDialog
        open={confirmLeave}
        onOpenChange={setConfirmLeave}
        title={link?.status === "pending" ? t("cancelInvite") : t("leaveTitle")}
        confirmLabel={link?.status === "pending" ? t("cancelInvite") : t("leave")}
        onConfirm={leave}
      >
        {link?.status === "accepted" && t("leaveNote")}
      </ConfirmDialog>
    </SectionCard>
  );
}
