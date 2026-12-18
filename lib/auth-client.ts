import { createAuthClient } from "better-auth/react";
import { oauthProviderClient } from "@better-auth/oauth-provider/client";

// Browser-side Better Auth client (Next.js App Router). baseURL is inferred from
// the current origin in the browser, so no value is hard-coded here.
// oauthProviderClient: while an AI assistant's OAuth authorization is under
// way (signed query in the URL), sign-in and consent carry it so the
// authorization resumes afterwards.
export const authClient = createAuthClient({ plugins: [oauthProviderClient()] });

export const { signIn, signUp, signOut, useSession } = authClient;
