import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => import("./helpers/session").then((m) => m.headersMock));
vi.mock("@/lib/auth", () => import("./helpers/session").then((m) => m.authMock));

import { prisma } from "@/lib/prisma";
import { getUserData } from "@/lib/data";
import { seedDefaultsForUser } from "@/lib/user-seed";
import { createExpense } from "@/app/actions/expenses";
import { createGoal } from "@/app/actions/goals";
import { createAccount } from "@/app/actions/accounts";
import { createTontine, deleteTontine, setPotReceived, setRoundPaid, updateTontine } from "@/app/actions/tontines";
import {
  acceptInvite, declineInvite, getCoupleView, leaveCouple, sendInvite, setCommonBudget, updateMyShares,
} from "@/app/actions/couple";
import { NO_SHARES } from "@/lib/couple";
import { createTestUser, removeUsers, type TestUser } from "./helpers/fixtures";
import { signInAs } from "./helpers/session";

// Phase 4: tontines are private; in the couple space nothing is visible by
// default, only what the partner chooses to share, only once the invitation
// is accepted, and never to a third person. Fictitious data only.

let alice: TestUser;
let bob: TestUser;
let eve: TestUser;
const ids = { tontine: "", aliceAccount: "", aliceSecret: "", aliceShared: "", aliceSecretGoal: "", invite: "", bobAccount: "" };
const tontineInput = {
  name: "Tontine fictive", contribution: 50, frequency: "monthly" as const, startDate: "2026-12-01",
  participants: ["Alice", "Awa", "Jean"], myTurn: 1,
};

beforeAll(async () => {
  alice = await createTestUser("alice4");
  bob = await createTestUser("bob4");
  eve = await createTestUser("eve4");
  for (const u of [alice, bob, eve]) await seedDefaultsForUser(u.id);

  signInAs(alice);
  ids.tontine = (await createTontine(tontineInput)).id;
  ids.aliceAccount = (await createAccount({ name: "Compte fictif", balance: 1000, balanceDate: "2026-12-01" })).id;
  ids.aliceSecret = (await createExpense({ date: "2026-12-02", description: "ACHAT PRIVE FICTIF", category: "Other", amount: 30, status: "Paid" })).id;
  ids.aliceShared = (await createExpense({ date: "2026-12-03", description: "COURSES FICTIVES", category: "Food & Dining", amount: 80, status: "Paid", sharedPercent: 50 })).id;
  await createGoal({ name: "Vacances fictives", icon: "plane", saved: 100, target: 1000, targetDate: "2027-06-01", shared: true });
  ids.aliceSecretGoal = (await createGoal({ name: "Cadeau fictif", icon: "gift", saved: 10, target: 50, targetDate: "2027-01-01" })).id;

  signInAs(bob);
  ids.bobAccount = (await createAccount({ name: "Compte fictif", balance: 10, balanceDate: "2026-12-01" })).id;
});

afterAll(async () => {
  signInAs(null);
  await removeUsers([alice, bob, eve]);
  await prisma.$disconnect();
});

describe("tontines", () => {
  it("are visible and editable by their owner only", async () => {
    signInAs(alice);
    expect((await setRoundPaid(ids.tontine, 1, true)).paidRounds).toEqual([1]);
    expect((await setPotReceived(ids.tontine, true)).receivedCycles).toEqual([1]);
    // Fewer participants: rounds that no longer exist are dropped.
    await setRoundPaid(ids.tontine, 3, true);
    expect((await updateTontine(ids.tontine, { ...tontineInput, participants: ["Alice", "Awa"] })).paidRounds).toEqual([1]);

    signInAs(bob);
    expect((await getUserData()).tontines).toEqual([]);
    await expect(setRoundPaid(ids.tontine, 2, true)).rejects.toThrow("NOT_FOUND");
    await expect(setPotReceived(ids.tontine, false)).rejects.toThrow("NOT_FOUND");
    await expect(updateTontine(ids.tontine, tontineInput)).rejects.toThrow("NOT_FOUND");
    await deleteTontine(ids.tontine);

    signInAs(alice);
    expect((await getUserData()).tontines.map((t) => [t.paidRounds, t.receivedCycles, t.repeat])).toEqual([[[1], [1], false]]);
  });

  it("repeating tontine: rounds and received pots of later cycles are kept", async () => {
    signInAs(alice);
    const t = await createTontine({ ...tontineInput, repeat: true });
    expect(t.repeat).toBe(true);
    await setRoundPaid(t.id, 2, true);
    await setRoundPaid(t.id, 5, true); // cycle 2, position 2
    expect((await setPotReceived(t.id, true, 2)).receivedCycles).toEqual([2]);
    // Fewer participants on a repeating tontine: every round number keeps its date, nothing dropped.
    const edited = await updateTontine(t.id, { ...tontineInput, repeat: true, participants: ["Alice", "Awa"] });
    expect([edited.paidRounds, edited.receivedCycles]).toEqual([[2, 5], [2]]);
    // Cycle 1 also writes the old "received" column (rollback safety).
    await setPotReceived(t.id, true, 1);
    expect((await prisma.tontine.findUniqueOrThrow({ where: { id: t.id } })).received).toBe(true);
    await setPotReceived(t.id, false, 1);
    const row = await prisma.tontine.findUniqueOrThrow({ where: { id: t.id } });
    expect([row.received, row.receivedCycles]).toEqual([false, [2]]);
    await deleteTontine(t.id);
  });

  it("existing tontines: repeat off, ticked rounds and received pot kept", async () => {
    signInAs(alice);
    // A row as written before cycles existed: only `received`, my own round ticked.
    const old = await prisma.tontine.create({
      data: {
        userId: alice.id, name: "Ancienne", contribution: 500, frequency: "monthly", startDate: new Date("2026-11-05"),
        participants: ["Tidiane", "Alice", "Yannick", "Ally"], myTurn: 2, paidRounds: [1, 2], received: true,
      },
    });
    const t = (await getUserData()).tontines.find((x) => x.id === old.id)!;
    expect([t.repeat, t.paidRounds, t.receivedCycles]).toEqual([false, [1, 2], [1]]);
    await deleteTontine(old.id);
  });

  it("rejects a turn outside the participants", async () => {
    signInAs(alice);
    await expect(createTontine({ ...tontineInput, myTurn: 4 })).rejects.toThrow();
  });
});

describe("couple space", () => {
  it("an invitation shows only for the invited e-mail, and nothing is visible before acceptance", async () => {
    signInAs(alice);
    // Alice tries to share an account that is not hers: silently dropped.
    const sent = await sendInvite(bob.email.toUpperCase(), { charges: true, accountIds: [ids.aliceAccount, ids.bobAccount], budget: true, goals: true });
    expect(sent.link).toMatchObject({ role: "inviter", status: "pending", inviteeEmail: bob.email });
    expect(sent.link?.myShares.accountIds).toEqual([ids.aliceAccount]);
    expect(await getCoupleView()).toBeNull();

    signInAs(eve);
    expect((await getUserData()).couple).toEqual({ link: null, received: [] });
    expect(await getCoupleView()).toBeNull();

    signInAs(bob);
    const bobState = (await getUserData()).couple;
    expect(bobState.received.map((r) => r.inviterName)).toEqual([alice.name]);
    ids.invite = bobState.received[0].id;
    expect(await getCoupleView()).toBeNull();

    // Eve cannot accept or decline an invitation meant for Bob.
    signInAs(eve);
    await expect(acceptInvite(ids.invite, NO_SHARES)).rejects.toThrow("NOT_FOUND");
    await declineInvite(ids.invite);
  });

  it("after acceptance each sees only what the other shares", async () => {
    signInAs(bob);
    await acceptInvite(ids.invite, NO_SHARES); // Bob shares nothing

    const bobView = (await getCoupleView())!;
    expect(bobView.partnerName).toBe(alice.name);
    expect(bobView.partnerCharges.map((e) => e.id)).toEqual([ids.aliceShared]);
    expect(bobView.partnerGoals.map((g) => g.name)).toEqual(["Vacances fictives"]);
    expect(bobView.partnerAccounts.map((a) => [a.account.id, a.current])).toEqual([[ids.aliceAccount, 890]]);
    // The private expense is in the shared main account's operations (whole
    // account shared), but never in the charges list.
    expect(bobView.partnerCharges.some((e) => e.id === ids.aliceSecret)).toBe(false);

    signInAs(alice);
    const aliceView = (await getCoupleView())!;
    expect([aliceView.partnerCharges, aliceView.partnerGoals, aliceView.partnerAccounts]).toEqual([[], [], []]);

    signInAs(eve);
    expect(await getCoupleView()).toBeNull();
    await expect(updateMyShares(NO_SHARES)).rejects.toThrow("NOT_FOUND");
    await expect(setCommonBudget(10)).rejects.toThrow("NOT_FOUND");
    await leaveCouple(); // no link: nothing happens to Alice and Bob
  });

  it("unsharing hides it again at once", async () => {
    signInAs(alice);
    await updateMyShares({ charges: false, accountIds: [], budget: true, goals: false });
    await setCommonBudget(600);

    signInAs(bob);
    const v = (await getCoupleView())!;
    expect([v.partnerCharges, v.partnerGoals, v.partnerAccounts, v.commonBudget]).toEqual([[], [], [], 600]);
  });

  it("one link at a time, no self-invitation, and leaving ends everything", async () => {
    signInAs(eve);
    await expect(sendInvite(eve.email, NO_SHARES)).rejects.toThrow("SELF_INVITE");
    await sendInvite(alice.email, NO_SHARES);
    signInAs(alice);
    expect((await getUserData()).couple.received).toEqual([]); // already linked: not shown
    await expect(sendInvite(eve.email, NO_SHARES)).rejects.toThrow("ALREADY_LINKED");

    signInAs(bob);
    await leaveCouple();
    expect(await getCoupleView()).toBeNull();
    signInAs(alice);
    expect(await getCoupleView()).toBeNull();
    expect((await getUserData()).couple.link).toBeNull();
  });

  it("unauthenticated calls are refused", async () => {
    signInAs(null);
    await expect(sendInvite("x@example.test", NO_SHARES)).rejects.toThrow("UNAUTHENTICATED");
    await expect(getCoupleView()).rejects.toThrow("UNAUTHENTICATED");
    await expect(createTontine(tontineInput)).rejects.toThrow("UNAUTHENTICATED");
  });
});
