"use client";

import { startTransition, useActionState } from "react";
import Link from "next/link";
import { switchBusiness } from "@/app/dashboard/actions";
import { CustomDropdown } from "@/components/ui/custom-dropdown";

export function BusinessSelector({ businessId, memberships }: {
  businessId: string;
  memberships: { businessId: string; businessName: string; workspaceOwnership?: "INDIVIDUAL" | "ORGANIZATION" }[];
}) {
  const [state, action, pending] = useActionState(switchBusiness, { error: "" });

  // One-step switching: picking a workspace runs the same switchBusiness
  // action the old submit button posted, with the same FormData payload.
  const switchTo = (nextBusinessId: string) => {
    if (pending || nextBusinessId === businessId) return;
    const formData = new FormData();
    formData.set("businessId", nextBusinessId);
    startTransition(() => action(formData));
  };

  if (memberships.length < 2) return <Link className="inline-flex min-h-11 items-center rounded-lg border border-black/20 px-3 text-sm font-semibold" href="/onboarding?new=workspace">Add workspace</Link>;
  return <div className="w-full min-w-0 space-y-2 sm:w-auto sm:min-w-56">
    <CustomDropdown
      label="Workspace"
      defaultValue={businessId}
      disabled={pending}
      onChange={switchTo}
      options={memberships.map((membership) => ({
        value: membership.businessId,
        label: membership.businessName,
        meta: membership.workspaceOwnership === "INDIVIDUAL" ? "Personal" : "Organization",
      }))}
    />
    <Link className="inline-flex min-h-11 items-center px-2 text-sm font-semibold underline" href="/onboarding?new=workspace">Add</Link>
    <p className="sr-only" role="status" aria-live="polite">{pending ? "Validating workspace access." : ""}</p>
    {state.error && <p role="alert" className="text-sm text-red-800">{state.error}</p>}
  </div>;
}
