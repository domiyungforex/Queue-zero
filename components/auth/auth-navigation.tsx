"use client";

import { ClerkFailed, ClerkLoaded, ClerkLoading, ClerkProvider, Show, useClerk } from "@clerk/nextjs";
import { LogOut } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { publicEnv } from "@/lib/env";

const linkClass = "inline-flex min-h-11 items-center rounded-lg px-3 py-2 text-sm font-medium";

type SignOutVariant = "default" | "full";

export function AuthNavigation({ showDashboard = true, signOutVariant = "default" }: { showDashboard?: boolean; signOutVariant?: SignOutVariant } = {}) {
  return (
    <ClerkProvider publishableKey={publicEnv.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY} signInUrl="/sign-in" signUpUrl="/sign-up" afterSignOutUrl="/">
      <AuthNavigationContent showDashboard={showDashboard} signOutVariant={signOutVariant} />
    </ClerkProvider>
  );
}

function AuthNavigationContent({ showDashboard, signOutVariant }: { showDashboard: boolean; signOutVariant: SignOutVariant }) {
  const { signOut } = useClerk();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  async function handleSignOut() {
    setSigningOut(true);
    setSignOutError(null);
    try {
      await signOut({ redirectUrl: "/" });
    } catch {
      setSignOutError("Couldn’t sign out. Please try again.");
    } finally {
      setSigningOut(false);
    }
  }

  const full = signOutVariant === "full";
  return (
    <div className={full ? "w-full" : "flex flex-wrap items-center gap-1"}>
      <ClerkLoading>
        <span className="px-3 text-sm text-muted" role="status">Loading account…</span>
      </ClerkLoading>
      <ClerkFailed>
        <Link href="/sign-in" className={linkClass}>Account unavailable</Link>
      </ClerkFailed>
      <ClerkLoaded>
        <Show when="signed-out">
          <Link href="/sign-in" className={linkClass}>Sign in</Link>
          <Link href="/sign-up" className={`${linkClass} bg-primary text-white`}>Get started</Link>
        </Show>
        <Show when="signed-in">
          {showDashboard && <Link href="/dashboard" prefetch={false} className={linkClass}>Dashboard</Link>}
          <button
            onClick={handleSignOut}
            disabled={signingOut}
            aria-busy={signingOut}
            className={full
              ? "flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#ffe9e7] px-4 text-[15px] font-semibold text-[#97453f] transition-colors hover:bg-[#ffdcd8] active:bg-[#ffc9c4] disabled:cursor-wait disabled:opacity-60"
              : `${linkClass} cursor-pointer gap-2 border border-black/15 transition-colors hover:border-transparent hover:bg-[#ffe9e7] hover:text-[#97453f] disabled:cursor-wait disabled:opacity-60`}
          >
            <LogOut size={17} aria-hidden="true" />
            {signingOut ? "Signing out…" : "Sign out"}
          </button>
          {signOutError && <p role="alert" className="w-full text-sm">{signOutError}</p>}
        </Show>
      </ClerkLoaded>
    </div>
  );
}
