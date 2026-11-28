"use client";
import { useActionState, useEffect, useRef, useState } from "react";
import { submitInquiry } from "@/lib/contact/actions";
import { useToast } from "@/components/ui/toast";
import styles from "./site.module.css";
export function InquiryForm({ requestId }: { requestId: string }) {
  const [state, action, pending] = useActionState(submitInquiry, { error: "" });
  const [id] = useState(requestId);
  const toast = useToast();
  const toastedError = useRef("");
  useEffect(() => {
    if (!state.error || toastedError.current === state.error) return;
    toastedError.current = state.error;
    toast.error(state.error);
  }, [state.error, toast]);
  return <form action={action} className={styles.inquiryForm}><input type="hidden" name="requestId" value={id} /><div hidden aria-hidden="true"><label>Website<input name="website" tabIndex={-1} autoComplete="off" /></label></div><label>Your name<input name="name" autoComplete="name" required maxLength={100} /></label><label>Email address<input name="email" type="email" autoComplete="email" required maxLength={254} /></label><label>How can we help?<textarea name="message" required minLength={10} maxLength={4000} /></label><p className="text-sm">Please do not include passwords, medical records or customer ticket links.</p><button className={styles.button} disabled={pending}>{pending ? "Saving inquiry…" : "Send inquiry"}</button></form>;
}
