import { prisma } from "@/lib/prisma";

// Fictitious test users only. Ids are random per run so parallel or aborted
// runs never collide; `removeUsers` cascades every row they own.

export type TestUser = { id: string; name: string; email: string };

export async function createTestUser(label: string): Promise<TestUser> {
  const suffix = Math.random().toString(36).slice(2, 10);
  const user = {
    id: `test-${label}-${suffix}`,
    name: `Test ${label}`,
    email: `${label}-${suffix}@example.test`,
  };
  await prisma.user.create({ data: user });
  return user;
}

export async function removeUsers(users: TestUser[]) {
  await prisma.user.deleteMany({ where: { id: { in: users.map((u) => u.id) } } });
}
