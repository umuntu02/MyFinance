import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { LoginForm } from "@/components/auth/login-form";

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Already signed in → skip the login screen, unless an AI assistant's OAuth
  // authorization (signed query) asks the user to sign in again.
  const oauthFlow = "sig" in (await searchParams);
  const session = await auth.api.getSession({ headers: await headers() });
  if (session && !oauthFlow) redirect("/dashboard");

  return <LoginForm />;
}
