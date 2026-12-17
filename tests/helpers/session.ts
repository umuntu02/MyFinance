// Fake Better Auth session for Server Action tests. The real `requireUserId`
// and `getUserData` run unchanged: only `auth.api.getSession` (and the Next
// request headers it reads) are replaced, so the user id still comes from the
// "session", never from the caller — exactly like in production.
//
// Usage in a test file (vi.mock is hoisted per file, so it lives there):
//   vi.mock("next/headers", () => import("./helpers/session").then((m) => m.headersMock));
//   vi.mock("@/lib/auth", () => import("./helpers/session").then((m) => m.authMock));

let currentUser: { id: string; name: string; email?: string } | null = null;

export function signInAs(user: { id: string; name: string; email?: string } | null) {
  currentUser = user;
}

export const headersMock = {
  headers: async () => new Headers(),
};

export const authMock = {
  auth: {
    api: {
      getSession: async () => (currentUser ? { user: currentUser, session: {} } : null),
    },
  },
};
