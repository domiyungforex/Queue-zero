"use client";

import { useEffect, useRef } from "react";
import { useToast } from "@/components/ui/toast";

/**
 * Flash toast for the queue create/edit flow: those forms redirect to the
 * queue page with ?saved=created|updated|status, and the server page passes
 * the resolved message here so the outcome pops up instead of sitting in a
 * static banner. Fires once per mount.
 */
export function QueueSavedToast({ message }: { message: string | null }) {
  const toast = useToast();
  const shownRef = useRef(false);

  useEffect(() => {
    if (!message || shownRef.current) return;
    shownRef.current = true;
    toast.success(message);
  }, [message, toast]);

  return null;
}
