"use client";

import { ClerkFailed, ClerkLoaded, ClerkLoading, ClerkProvider, useUser } from "@clerk/nextjs";
import { useState } from "react";
import { authErrorMessage, isValidAuthEmail, normalizeAuthEmail } from "@/lib/auth/ui";
import { publicEnv } from "@/lib/env";

type ClerkUser = NonNullable<ReturnType<typeof useUser>["user"]>;
type EmailAddressResource = Awaited<ReturnType<ClerkUser["createEmailAddress"]>>;
type Feedback = { ok: boolean; message: string } | null;

function FeedbackNotice({ feedback }: { feedback: Feedback }) {
  if (!feedback) return null;
  return (
    <p role={feedback.ok ? "status" : "alert"} className={`notice ${feedback.ok ? "success" : "warning"}`}>
      {feedback.message}
    </p>
  );
}

function AccountFormContent({ pendingInvitation }: { pendingInvitation: boolean }) {
  const { user } = useUser();
  if (!user) {
    return (
      <div className="settings-form">
        <p role="alert">Your account details are not available. Sign in again to manage your account.</p>
      </div>
    );
  }
  return <AccountForms user={user} pendingInvitation={pendingInvitation} />;
}

function AccountForms({ user, pendingInvitation }: { user: ClerkUser; pendingInvitation: boolean }) {
  const [firstName, setFirstName] = useState(user.firstName ?? "");
  const [lastName, setLastName] = useState(user.lastName ?? "");
  const [nameBusy, setNameBusy] = useState(false);
  const [nameFeedback, setNameFeedback] = useState<Feedback>(null);

  const [newEmail, setNewEmail] = useState("");
  const [pendingAddress, setPendingAddress] = useState<EmailAddressResource | null>(null);
  const [code, setCode] = useState("");
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailFeedback, setEmailFeedback] = useState<Feedback>(null);

  const currentEmail = user.primaryEmailAddress?.emailAddress ?? "";

  async function saveName(event: React.FormEvent) {
    event.preventDefault();
    const first = firstName.trim();
    const last = lastName.trim();
    if (!first || !last) {
      setNameFeedback({ ok: false, message: "Enter your first and last name." });
      return;
    }
    setNameBusy(true);
    setNameFeedback(null);
    try {
      await user.update({ firstName: first, lastName: last });
      setNameFeedback({ ok: true, message: "Your name has been updated." });
    } catch (error) {
      setNameFeedback({ ok: false, message: authErrorMessage(error, "account") });
    } finally {
      setNameBusy(false);
    }
  }

  async function startEmailChange(event: React.FormEvent) {
    event.preventDefault();
    const email = normalizeAuthEmail(newEmail);
    if (!isValidAuthEmail(email)) {
      setEmailFeedback({ ok: false, message: "Enter a valid email address." });
      return;
    }
    if (email === normalizeAuthEmail(currentEmail)) {
      setEmailFeedback({ ok: false, message: "That is already your current email address." });
      return;
    }
    if (user.emailAddresses.some((address) => normalizeAuthEmail(address.emailAddress) === email)) {
      setEmailFeedback({ ok: false, message: "That email address is already on your account." });
      return;
    }
    setEmailBusy(true);
    setEmailFeedback(null);
    try {
      const address = await user.createEmailAddress({ email });
      await address.prepareVerification({ strategy: "email_code" });
      setPendingAddress(address);
      setCode("");
      setEmailFeedback({
        ok: true,
        message: `We sent a verification code to ${email}. Enter it below to confirm your new email address.`,
      });
    } catch (error) {
      setEmailFeedback({ ok: false, message: authErrorMessage(error, "account") });
    } finally {
      setEmailBusy(false);
    }
  }

  async function resendCode() {
    if (!pendingAddress) return;
    setEmailBusy(true);
    setEmailFeedback(null);
    try {
      await pendingAddress.prepareVerification({ strategy: "email_code" });
      setEmailFeedback({ ok: true, message: "A new verification code is on its way to your new email address." });
    } catch (error) {
      setEmailFeedback({ ok: false, message: authErrorMessage(error, "resend") });
    } finally {
      setEmailBusy(false);
    }
  }

  async function confirmEmailChange(event: React.FormEvent) {
    event.preventDefault();
    if (!pendingAddress) return;
    if (!code.trim()) {
      setEmailFeedback({ ok: false, message: "Enter the verification code sent to your new email address." });
      return;
    }
    setEmailBusy(true);
    setEmailFeedback(null);
    try {
      const verified = await pendingAddress.attemptVerification({ code: code.trim() });
      if (verified.verification.status !== "verified") {
        setEmailFeedback({ ok: false, message: "That code could not be verified. Check it and try again, or request a new code." });
        return;
      }
      const oldAddress = user.primaryEmailAddress;
      await user.update({ primaryEmailAddressId: verified.id });
      if (oldAddress && oldAddress.id !== verified.id) {
        // The new address is already primary, so a failure to remove the
        // old one must not undo the change in the member's eyes.
        await oldAddress.destroy().catch(() => undefined);
      }
      setPendingAddress(null);
      setNewEmail("");
      setCode("");
      setEmailFeedback({
        ok: true,
        message: "Your email address has been changed. Use the new address the next time you sign in.",
      });
    } catch (error) {
      setEmailFeedback({ ok: false, message: authErrorMessage(error, "verify") });
    } finally {
      setEmailBusy(false);
    }
  }

  function cancelEmailChange() {
    setPendingAddress(null);
    setCode("");
    setEmailFeedback(null);
  }

  return (
    <div className="settings-form">
      <div className="panel-heading">
        <div>
          <h2>Your details</h2>
          <p>Your name and sign-in email, shared by every workspace you belong to.</p>
        </div>
      </div>

      <form onSubmit={saveName}>
        <fieldset disabled={nameBusy}>
          <label>
            First name
            <input
              name="firstName"
              required
              maxLength={100}
              autoComplete="given-name"
              value={firstName}
              onChange={(event) => setFirstName(event.target.value)}
            />
          </label>
          <label>
            Last name
            <input
              name="lastName"
              required
              maxLength={100}
              autoComplete="family-name"
              value={lastName}
              onChange={(event) => setLastName(event.target.value)}
            />
          </label>
        </fieldset>
        <FeedbackNotice feedback={nameFeedback} />
        <button className="button-primary" type="submit" disabled={nameBusy}>
          {nameBusy ? "Saving…" : "Save name"}
        </button>
      </form>

      <hr style={{ border: 0, borderTop: "1px solid #e6e9df", margin: "30px 0" }} />

      <h2>Email address</h2>
      <p>
        Your current email address is <strong>{currentEmail}</strong>. It is the address you sign in with, and the
        address workspace invitations are matched to.
      </p>
      {pendingInvitation && (
        <p role="alert" className="notice warning">
          You have a pending workspace invitation that was sent to your current email address. If you change your
          email, that invitation will stop working, and an admin will need to send a new invitation to your new
          address. You can still continue with the change.
        </p>
      )}
      {!pendingAddress ? (
        <form onSubmit={startEmailChange}>
          <fieldset disabled={emailBusy}>
            <label>
              New email address
              <input
                name="newEmail"
                type="email"
                inputMode="email"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoComplete="email"
                required
                maxLength={254}
                placeholder="you@example.com"
                value={newEmail}
                onChange={(event) => setNewEmail(event.target.value)}
              />
            </label>
          </fieldset>
          <FeedbackNotice feedback={emailFeedback} />
          <button className="button-primary" type="submit" disabled={emailBusy}>
            {emailBusy ? "Sending code…" : "Send verification code"}
          </button>
        </form>
      ) : (
        <form onSubmit={confirmEmailChange}>
          <fieldset disabled={emailBusy}>
            <label>
              Verification code
              <input
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                required
                maxLength={12}
                placeholder="Enter the code from your new inbox"
                value={code}
                onChange={(event) => setCode(event.target.value)}
              />
              <small>The code was sent to {pendingAddress.emailAddress}. Confirming makes it your primary email address and removes the old one.</small>
            </label>
          </fieldset>
          <FeedbackNotice feedback={emailFeedback} />
          <div className="button-row">
            <button className="button-primary" type="submit" disabled={emailBusy}>
              {emailBusy ? "Confirming…" : "Confirm new email"}
            </button>
            <button className="button-secondary" type="button" disabled={emailBusy} onClick={() => void resendCode()}>
              Resend code
            </button>
            <button className="button-quiet" type="button" disabled={emailBusy} onClick={cancelEmailChange}>
              Use a different email
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

export function AccountForm({ pendingInvitation }: { pendingInvitation: boolean }) {
  return (
    <ClerkProvider publishableKey={publicEnv.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY} signInUrl="/sign-in" signUpUrl="/sign-up" afterSignOutUrl="/">
      <ClerkLoading>
        <div className="settings-form">
          <p role="status">Loading your account…</p>
        </div>
      </ClerkLoading>
      <ClerkFailed>
        <div className="settings-form">
          <p role="alert">Your account details could not be loaded. Check your connection and try again.</p>
        </div>
      </ClerkFailed>
      <ClerkLoaded>
        <AccountFormContent pendingInvitation={pendingInvitation} />
      </ClerkLoaded>
    </ClerkProvider>
  );
}
