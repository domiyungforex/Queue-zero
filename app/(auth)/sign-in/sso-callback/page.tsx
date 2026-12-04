"use client";

import { useClerk, useSignIn, useSignUp } from "@clerk/nextjs";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { safeAuthReturn } from "@/lib/school-student/return-url";
import { authErrorMessage } from "@/lib/auth/ui";
import { publicEnv } from "@/lib/env";

function OAuthCallbackContent() {
  const clerk = useClerk();
  const { signIn } = useSignIn();
  const { signUp } = useSignUp();
  const router = useRouter();
  const search = useSearchParams();
  const started = useRef(false);
  const [error, setError] = useState("");

  const returnTo = safeAuthReturn(
    search.get("redirect_url"),
    "/dashboard",
    publicEnv.NEXT_PUBLIC_APP_URL,
  );

  useEffect(() => {
    if (!clerk.loaded || started.current) return;
    started.current = true;

    // The auth pages resume an unfinished attempt in Turnmark's own design:
    // they read the live sign-in/sign-up state on mount and show the exact
    // step that is still owed (missing profile fields, a second factor).
    const continueAt = (mode: "sign-in" | "sign-up") => {
      const query = new URLSearchParams({ redirect_url: returnTo });
      router.replace(`/${mode}?${query.toString()}`);
    };

    const navigateToDestination = (session: { currentTask?: unknown } | null, decorateUrl: (url: string) => string) => {
      // A required session task continues on the sign-in page, in our design.
      if (session?.currentTask) {
        continueAt("sign-in");
        return;
      }
      window.location.assign(decorateUrl(returnTo));
    };

    void (async () => {
      try {
        // In the current Clerk SDK, createdSessionId is the reliable typed
        // indicator that a sign-in attempt has produced a session.
        if (signIn.createdSessionId) {
          await signIn.finalize({ navigate: ({ session, decorateUrl }) => navigateToDestination(session, decorateUrl) });
          return;
        }

        if (signUp.status === "complete") {
          await signUp.finalize({ navigate: ({ session, decorateUrl }) => navigateToDestination(session, decorateUrl) });
          return;
        }

        // Clerk can transfer an OAuth attempt to sign-up when no account exists,
        // or back to sign-in when the identity belongs to an existing account.
        if (signUp.isTransferable) {
          const { error: transferError } = await signIn.create({ transfer: true });
          if (transferError) throw transferError;
          if (signIn.createdSessionId) {
            await signIn.finalize({ navigate: ({ session, decorateUrl }) => navigateToDestination(session, decorateUrl) });
            return;
          }
        }

        if (signIn.status === "needs_second_factor" || signIn.status === "needs_client_trust") {
          continueAt("sign-in");
          return;
        }

        if (signUp.status === "missing_requirements") {
          continueAt("sign-up");
          return;
        }

        // Any other unresolved state continues on the sign-in page rather
        // than leaving users on a blank callback page.
        continueAt("sign-in");
      } catch (cause) {
        // Surface the real reason (a denied Google prompt, a failed
        // transfer) instead of one fixed sentence for every failure.
        setError(authErrorMessage(cause, "sign-in"));
        started.current = false;
      }
    })();
  }, [clerk.loaded, returnTo, router, signIn, signUp]);

  if (error) {
    return (
      <main className="mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center gap-4 px-6 text-center">
        <h1 className="text-xl font-semibold text-neutral-900">Couldn’t finish signing in</h1>
        <p className="text-sm text-neutral-600">{error}</p>
        <button
          type="button"
          className="rounded-xl bg-neutral-900 px-5 py-3 text-sm font-semibold text-white"
          onClick={() => router.replace(`/sign-in?redirect_url=${encodeURIComponent(returnTo)}`)}
        >
          Back to sign in
        </button>
      </main>
    );
  }

  return (
    <main className="flex min-h-[60vh] items-center justify-center px-6" aria-live="polite">
      <p className="text-sm text-neutral-600">Completing secure Google sign-in…</p>
    </main>
  );
}

export default function GoogleSSOCallbackPage() {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-[60vh] items-center justify-center px-6">
          <p className="text-sm text-neutral-600">Loading secure sign-in…</p>
        </main>
      }
    >
      <OAuthCallbackContent />
    </Suspense>
  );
}
