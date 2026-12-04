"use client";

import Link from "next/link";
import Image from "next/image";
import { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ArrowRight, Check, LockKeyhole, Mail, User } from "lucide-react";
import { ClerkFailed, ClerkLoaded, ClerkLoading, useAuth, useSignIn, useSignUp } from "@clerk/nextjs";
import { CodeInput } from "./code-input";
import { authErrorMessage, isValidAuthEmail, missingRequirementsRoute, normalizeAuthEmail } from "@/lib/auth/ui";
import { TURNMARK_ASSETS } from "@/lib/brand/assets";
import { publicEnv } from "@/lib/env";
import { safeAuthReturn } from "@/lib/school-student/return-url";
import styles from "./auth-form.module.css";

type Step = "start" | "verify" | "complete-profile" | "second-factor" | "reset-code" | "reset-password" | "task";
type MfaStrategy = "email_code" | "totp" | "backup_code";

/** Seconds a fresh code step waits before it offers to resend. */
const RESEND_WAIT_SECONDS = 30;
/** How long the green Verified state shows before the flow continues. */
const VERIFIED_PAUSE_MS = 1000;

function formatResendClock(totalSeconds: number) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

const PLANS = ["free", "starter", "events", "growth", "education"];

function passwordScore(value: string): { score: number; label: string; hint: string } {
  let score = 0;
  if (value.length >= 8) score += 1;
  if (value.length >= 12) score += 1;
  if (/[a-z]/.test(value) && /[A-Z]/.test(value)) score += 1;
  if (/\d/.test(value)) score += 1;
  if (/[^A-Za-z0-9]/.test(value)) score += 1;
  const capped = Math.min(score, 4);
  if (!value) return { score: 0, label: "", hint: "Use at least 8 characters." };
  if (capped <= 1) return { score: capped, label: "Weak", hint: "Add more characters, a number or a symbol." };
  if (capped === 2) return { score: capped, label: "Fair", hint: "Add a number or a symbol to make it stronger." };
  if (capped === 3) return { score: capped, label: "Good", hint: "Good. One more character type makes it strong." };
  return { score: capped, label: "Strong", hint: "Strong password." };
}

function AuthFormInner({ mode }: { mode: "sign-in" | "sign-up" }) {
  const { isSignedIn } = useAuth();
  const { signIn } = useSignIn();
  const { signUp } = useSignUp();
  const search = useSearchParams();
  const returnTo = safeAuthReturn(search.get("redirect_url"), mode === "sign-up" ? "/onboarding" : "/dashboard", publicEnv.NEXT_PUBLIC_APP_URL);
  // Plan chosen on the public pricing page (/sign-up?plan=starter). Shown so
  // the selection is not silently lost; billing itself still happens after
  // onboarding, in the dashboard.
  const planParam = mode === "sign-up" ? search.get("plan")?.toLowerCase() : null;
  const selectedPlan = planParam && PLANS.includes(planParam) ? planParam[0].toUpperCase() + planParam.slice(1) : null;

  const [step, setStep] = useState<Step>("start");
  const [method, setMethod] = useState<"password" | "code">("password");
  const [identifier, setIdentifier] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [code, setCode] = useState("");
  const [mfaStrategy, setMfaStrategy] = useState<MfaStrategy>("email_code");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [socialBusy, setSocialBusy] = useState(false);
  // Glassy OTP state for the email code steps: the brief green Verified
  // moment after Clerk accepts a code, the shake replayed when it does
  // not, and the countdown that gates the resend offer.
  const [verified, setVerified] = useState(false);
  const [shakeKey, setShakeKey] = useState(0);
  const [resendSeconds, setResendSeconds] = useState(0);
  const resumed = useRef(false);
  // The Verified moment only counts if it is actually painted. Clerk can
  // mark the session active the moment a code is accepted, and both the
  // navigation effect below and the render guard react to isSignedIn in
  // that same commit, tearing the form down before the green state can
  // show. That is what the first live sign-in did: the button still read
  // "One moment…" when the dashboard replaced it, because showVerified
  // only ever delayed this form's own finalize call. This hold is set
  // before a code verification starts and released when the flow may
  // proceed, and both of those paths check it, so the pause gates every
  // way out of the form, not just the finalize it precedes.
  const successHoldRef = useRef(false);

  const other = mode === "sign-in" ? "sign-up" : "sign-in";
  const strength = passwordScore(password);

  // Returning from Google (or another provider) can leave the attempt one
  // step short: a brand new account still owes the fields Google does not
  // provide (username), and an existing account can owe a second factor.
  // Both continue here, in this design, instead of a second sign-in page.
  useEffect(() => {
    if (resumed.current) return;
    resumed.current = true;
    // Deferred a tick so the resumed step replaces the start step after the
    // first paint, matching how the Clerk signals settle on mount.
    const timer = window.setTimeout(() => {
      if (mode === "sign-up" && signUp.status === "missing_requirements") {
        void routeMissingRequirements().catch((cause) => {
          setStep("start");
          // The only step in that route that can throw is sending the
          // verification code, so surface its real reason (a rate limit
          // reads very differently from a rejected address) instead of
          // a blanket "could not be finished".
          setError(authErrorMessage(cause, "resend"));
        });
      }
      if (mode === "sign-in" && (signIn.status === "needs_second_factor" || signIn.status === "needs_client_trust")) {
        setStep("second-factor");
        const strategy = pickSecondFactorStrategy();
        setMfaStrategy(strategy);
        if (strategy === "email_code") {
          void signIn.mfa.sendEmailCode().catch(() => undefined);
        }
      }
    }, 0);
    return () => window.clearTimeout(timer);
    // Run once on mount; the Clerk objects are live signals after that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A session that is already active, including the moment a sign-in or
  // sign-up completes in this form and the session activates, goes
  // straight to the resolved destination. There is no continue page to
  // tap through: returnTo is the same validated return path the old
  // button pointed at, so an explicit redirect_url (for example back to
  // /admin) is honoured and the fallback stays /dashboard, or
  // /onboarding for a new account. The one exception is a code step's
  // Verified moment: while it is on screen, or its verification is
  // still in flight, this navigation waits, and the finalize call that
  // follows the moment performs the move instead.
  useEffect(() => {
    if (isSignedIn && !verified && !successHoldRef.current) {
      window.location.replace(returnTo);
    }
  }, [isSignedIn, returnTo, verified]);

  // A code step opens with a fresh resend countdown, whichever path
  // landed on it (sign-in code, sign-up, password reset, or a resumed
  // attempt that still owes an email verification). Adjusted during
  // render, the pattern React recommends for state that follows a
  // step change, instead of an effect.
  const [countdownStep, setCountdownStep] = useState(step);
  if (step !== countdownStep) {
    setCountdownStep(step);
    if (step === "verify" || step === "reset-code") {
      setResendSeconds(RESEND_WAIT_SECONDS);
    }
  }

  useEffect(() => {
    if (resendSeconds <= 0) return;
    const timer = window.setTimeout(() => setResendSeconds((current) => Math.max(0, current - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [resendSeconds]);

  // The green Verified moment: shown once Clerk has accepted the code,
  // held for about a second, then the flow continues on its own. It is
  // a confirmation, never a gate the user has to tap through. The
  // caller set successHoldRef before verifying; this releases it when
  // the moment ends, and the caller's finalize (or next step) then
  // proceeds exactly as it would have without the pause.
  async function showVerified() {
    setVerified(true);
    await new Promise<void>((resolve) => window.setTimeout(resolve, VERIFIED_PAUSE_MS));
    successHoldRef.current = false;
  }

  async function finalize(flow: typeof signIn | typeof signUp) {
    const finalized = await flow.finalize({
      navigate: ({ session, decorateUrl }) => {
        if (session.currentTask) {
          setStep("task");
          return;
        }
        window.location.assign(decorateUrl(returnTo));
      },
    });
    if (finalized.error) throw finalized.error;
  }

  // A sign-up that is one step short is not always short of profile
  // fields: the email may only need verifying, and an attempt left behind
  // by a failed social sign-up may have nothing left to collect at all.
  // Sending that last case to the profile form showed a page with no
  // fields and a button that could only fail, so route by what Clerk
  // says is actually blocking.
  async function routeMissingRequirements() {
    const route = missingRequirementsRoute(signUp.missingFields, signUp.unverifiedFields);
    if (route === "complete-profile") {
      setStep("complete-profile");
      return;
    }
    if (route === "verify-email") {
      if (signUp.emailAddress) setIdentifier(signUp.emailAddress);
      const sent = await signUp.verifications.sendEmailCode();
      if (sent.error) throw sent.error;
      setStep("verify");
      return;
    }
    setStep("start");
    setError("That earlier sign-up attempt could not be finished. Create your account with the form below instead.");
  }

  // Clerk can ask for one more verification after a correct first factor:
  // needs_second_factor when the user has MFA on, and needs_client_trust
  // when Device Trust flags a sign-in from a new device. Both are answered
  // with the same mfa methods on the same code step, so route them
  // together. Before the auth rebuild, attempts in either status fell
  // through to Clerk's prebuilt form, which handled them; without a branch
  // here they land on the generic failure message even though the
  // password was right.
  function needsMoreVerification() {
    return signIn.status === "needs_second_factor" || signIn.status === "needs_client_trust";
  }

  // The second factor the step opens on: email code when the account
  // offers it (it is the one this form can send without the user doing
  // anything), otherwise the first factor the account supports.
  // Opening on email code unconditionally left accounts whose only
  // second factor is an authenticator app or backup codes on a step
  // that would have submitted their code to the wrong verifier.
  function pickSecondFactorStrategy(): MfaStrategy {
    const factors = signIn.supportedSecondFactors ?? [];
    if (factors.some((factor) => factor.strategy === "email_code")) return "email_code";
    const first = factors[0]?.strategy;
    return first === "totp" || first === "backup_code" ? first : "email_code";
  }

  async function enterSecondFactorStep() {
    setStep("second-factor");
    // The first factor code is spent; the step starts empty rather
    // than showing it in the new method's boxes, where the first
    // digit typed over it would submit a mangled mix of both codes.
    setCode("");
    const strategy = pickSecondFactorStrategy();
    setMfaStrategy(strategy);
    if (strategy === "email_code") {
      await signIn.mfa.sendEmailCode();
    }
  }

  // Each method starts with an empty code: a code typed for one method
  // is meaningless to another, and the digit boxes would otherwise show
  // a backup code's letters where digits belong. Switching to the email
  // method sends its code, as the tab has always done.
  function switchMfaStrategy(next: MfaStrategy) {
    if (next === mfaStrategy) return;
    setMfaStrategy(next);
    setCode("");
    setError("");
    if (next === "email_code") {
      void signIn.mfa.sendEmailCode().catch(() => undefined);
    }
  }

  async function handleSignInPassword() {
    const id = identifier.trim();
    if (!id) {
      setError("Enter your email address or username.");
      return;
    }
    if (!password || password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    const result = await signIn.create({ identifier: id, password });
    if (result.error) throw result.error;
    if (signIn.status === "complete") {
      await finalize(signIn);
    } else if (needsMoreVerification()) {
      await enterSecondFactorStep();
    } else {
      setError("We could not complete sign-in. Check your details and try again.");
    }
  }

  async function sendSignInCode() {
    const email = normalizeAuthEmail(identifier);
    if (!isValidAuthEmail(email)) {
      setError("Enter a valid email address.");
      return;
    }
    setIdentifier(email);
    const result = await signIn.emailCode.sendCode({ emailAddress: email });
    if (result.error) throw result.error;
    setStep("verify");
  }

  async function handleSignUp() {
    const email = normalizeAuthEmail(identifier);
    if (!firstName.trim() || !lastName.trim()) {
      setError("Enter your first and last name.");
      return;
    }
    if (!isValidAuthEmail(email)) {
      setError("Enter a valid email address.");
      return;
    }
    if (!username.trim() || username.trim().length < 3) {
      setError("Choose a username of at least 3 characters.");
      return;
    }
    if (!password || password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setError("The two passwords do not match.");
      return;
    }
    if (!agreed) {
      setError("Please agree to the Terms of Service and Privacy Policy to continue.");
      return;
    }
    setIdentifier(email);
    const result = await signUp.create({
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      emailAddress: email,
      username: username.trim(),
      password,
    });
    if (result.error) throw result.error;
    const sent = await signUp.verifications.sendEmailCode();
    if (sent.error) throw sent.error;
    setStep("verify");
  }

  async function verifyCode(codeValue: string) {
    // Held from before Clerk sees the code: if accepting it activates
    // the session, the navigation paths stay gated until showVerified
    // releases the hold. A branch that routes anywhere else (a second
    // factor, missing profile fields, a failure message) releases it
    // first, so nothing but the success moment is ever held.
    successHoldRef.current = true;
    if (mode === "sign-in") {
      const result = await signIn.emailCode.verifyCode({ code: codeValue });
      if (result.error) throw result.error;
      if (signIn.status === "complete") {
        await showVerified();
        await finalize(signIn);
      } else if (needsMoreVerification()) {
        successHoldRef.current = false;
        await enterSecondFactorStep();
      } else {
        successHoldRef.current = false;
        setError("We could not complete sign-in. Please try again.");
      }
      return;
    }
    const result = await signUp.verifications.verifyEmailCode({ code: codeValue });
    if (result.error) throw result.error;
    if (signUp.status === "complete") {
      await showVerified();
      await finalize(signUp);
    } else if (signUp.status === "missing_requirements") {
      successHoldRef.current = false;
      await routeMissingRequirements();
    } else {
      successHoldRef.current = false;
      setError("We could not finish creating your account. Please try again.");
    }
  }

  async function completeProfile() {
    const missing = signUp.missingFields ?? [];
    if (missing.length === 0) {
      // Nothing to collect on this form; submitting an empty update can
      // only fail. Route by what is actually blocking instead.
      await routeMissingRequirements();
      return;
    }
    const update: Record<string, string> = {};
    if (missing.includes("first_name")) {
      if (!firstName.trim()) return setError("Enter your first name.");
      update.firstName = firstName.trim();
    }
    if (missing.includes("last_name")) {
      if (!lastName.trim()) return setError("Enter your last name.");
      update.lastName = lastName.trim();
    }
    if (missing.includes("username")) {
      if (!username.trim() || username.trim().length < 3) return setError("Choose a username of at least 3 characters.");
      update.username = username.trim();
    }
    if (missing.includes("email_address")) {
      const email = normalizeAuthEmail(identifier);
      if (!isValidAuthEmail(email)) return setError("Enter a valid email address.");
      update.emailAddress = email;
    }
    if (missing.includes("password")) {
      if (!password || password.length < 8) return setError("Password must be at least 8 characters.");
      if (password !== confirmPassword) return setError("The two passwords do not match.");
      update.password = password;
    }
    const result = await signUp.update(update);
    if (result.error) throw result.error;
    if (signUp.status === "complete") {
      await finalize(signUp);
    } else if ((signUp.unverifiedFields ?? []).includes("email_address")) {
      const sent = await signUp.verifications.sendEmailCode();
      if (sent.error) throw sent.error;
      setStep("verify");
    } else if (signUp.status === "missing_requirements") {
      await routeMissingRequirements();
      if (missingRequirementsRoute(signUp.missingFields, signUp.unverifiedFields) === "complete-profile") {
        setError("A few details are still needed. Check the form and try again.");
      }
    } else {
      setError("We could not finish creating your account. Please try again.");
    }
  }

  async function verifySecondFactor(codeValue: string) {
    // A completed second factor completes the sign-in, so it gets the
    // same Verified moment as a first factor code: the hold is set
    // before Clerk sees the code and released on every branch that
    // routes anywhere but the success pause.
    successHoldRef.current = true;
    const result =
      mfaStrategy === "email_code"
        ? await signIn.mfa.verifyEmailCode({ code: codeValue })
        : mfaStrategy === "totp"
          ? await signIn.mfa.verifyTOTP({ code: codeValue })
          : await signIn.mfa.verifyBackupCode({ code: codeValue });
    if (result.error) throw result.error;
    if (signIn.status === "complete") {
      await showVerified();
      await finalize(signIn);
    } else {
      successHoldRef.current = false;
      setError("That code was not accepted. Check it and try again.");
    }
  }

  async function startPasswordReset() {
    const email = normalizeAuthEmail(identifier);
    if (!isValidAuthEmail(email)) {
      setError("Enter your account email address first, then choose Forgot password.");
      return;
    }
    setIdentifier(email);
    const created = await signIn.create({ identifier: email });
    if (created.error) throw created.error;
    const sent = await signIn.resetPasswordEmailCode.sendCode();
    if (sent.error) throw sent.error;
    setStep("reset-code");
  }

  async function verifyResetCode(codeValue: string) {
    successHoldRef.current = true;
    const result = await signIn.resetPasswordEmailCode.verifyCode({ code: codeValue });
    if (result.error) throw result.error;
    if (signIn.status === "needs_new_password") {
      await showVerified();
      setPassword("");
      setConfirmPassword("");
      setVerified(false);
      setStep("reset-password");
    } else {
      successHoldRef.current = false;
      setError("That code was not accepted. Check it and try again.");
    }
  }

  async function submitNewPassword() {
    if (!password || password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setError("The two passwords do not match.");
      return;
    }
    const result = await signIn.resetPasswordEmailCode.submitPassword({ password });
    if (result.error) throw result.error;
    if (signIn.status === "complete") {
      await finalize(signIn);
    } else {
      setError("We could not finish resetting your password. Please try again.");
    }
  }

  // One run of the current step. The digit boxes call this directly with
  // the code they just completed, because the form state for that code is
  // still settling; the form submit passes nothing and uses the state.
  async function runFlow(codeOverride?: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (step === "verify") return await verifyCode(codeOverride ?? code);
      if (step === "complete-profile") return await completeProfile();
      if (step === "second-factor") return await verifySecondFactor(codeOverride ?? code);
      if (step === "reset-code") return await verifyResetCode(codeOverride ?? code);
      if (step === "reset-password") return await submitNewPassword();
      if (mode === "sign-in") {
        if (method === "code") return await sendSignInCode();
        return await handleSignInPassword();
      }
      return await handleSignUp();
    } catch (cause) {
      // A rejected code is never held: the hold comes off in the same
      // breath as the Verified state, so the real error and the shake
      // land immediately.
      successHoldRef.current = false;
      setVerified(false);
      if (step === "verify" || step === "reset-code" || step === "second-factor") setShakeKey((current) => current + 1);
      setError(authErrorMessage(cause, step === "verify" || step === "reset-code" || step === "second-factor" ? "verify" : mode));
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await runFlow();
  }

  async function resend() {
    if (busy) return;
    setBusy(true);
    setError("");
    let sent = false;
    try {
      if (step === "verify") {
        const result = mode === "sign-in" ? await signIn.emailCode.sendCode({ emailAddress: normalizeAuthEmail(identifier) }) : await signUp.verifications.sendEmailCode();
        if (result.error) throw result.error;
        sent = true;
      } else if (step === "reset-code") {
        const result = await signIn.resetPasswordEmailCode.sendCode();
        if (result.error) throw result.error;
        sent = true;
      } else if (step === "second-factor" && mfaStrategy === "email_code") {
        const result = await signIn.mfa.sendEmailCode();
        if (result.error) throw result.error;
      }
    } catch (cause) {
      setError(authErrorMessage(cause, "resend"));
    } finally {
      setBusy(false);
    }
    // A fresh code restarts the countdown that gates the next resend.
    if (sent) setResendSeconds(RESEND_WAIT_SECONDS);
  }

  function restart() {
    if (busy) return;
    setStep("start");
    setCode("");
    setError("");
    successHoldRef.current = false;
    setVerified(false);
    setMethod("password");
  }

  function editEmail() {
    if (busy) return;
    setStep("start");
    setCode("");
    setError("");
    successHoldRef.current = false;
    setVerified(false);
    // The identifier stays in its field so a typo can be corrected and a
    // new code sent to the right address; every other field Start over
    // preserved (names, username, password) is preserved the same way. A
    // sign-in code lands back on the code method so the corrected address
    // can request a fresh code directly; the other flows return to the
    // password method, where the Forgot password action lives.
    setMethod(step === "verify" && mode === "sign-in" ? "code" : "password");
  }

  async function authenticateWithGoogle() {
    if (busy || socialBusy) return;
    setSocialBusy(true);
    setError("");
    try {
      // The Clerk future API resolves with an error instead of throwing,
      // so check the result: an unchecked failure left the button stuck
      // on "Opening Google…" with no message and no way forward.
      const result = await signIn.sso({
        strategy: "oauth_google",
        redirectUrl: returnTo,
        redirectCallbackUrl: `/sign-in/sso-callback?redirect_url=${encodeURIComponent(returnTo)}`,
      });
      if (result.error) throw result.error;
    } catch (cause) {
      setError(authErrorMessage(cause, mode));
      setSocialBusy(false);
    }
  }

  if (isSignedIn && !verified && !successHoldRef.current) {
    // The effect above is already navigating to the destination; show
    // the standard loading state for the moment that takes. During a
    // code step's Verified moment (or the verification still in flight
    // that leads to it) the form stays mounted instead, so the green
    // state is what the user sees until the move happens.
    return <AuthFormLoading />;
  }

  const missing = signUp.missingFields ?? [];
  const secondFactors = signIn.supportedSecondFactors ?? [];
  // The address an email second factor was sent to, as far as the form can
  // know it in full: the identifier typed into this form when it is an
  // email address, else the identifier recorded on the sign-in attempt
  // itself (the source that survives a page reload resuming at this
  // step, when the form's own field is empty again). When the attempt
  // was made with a username, neither holds the address, and the only
  // source left is the masked identifier Clerk reports for the email
  // code factor; Clerk does not hand the full address to a sign-in it
  // cannot tie to the address the user typed, so the mask stays there.
  const emailCodeFactor = secondFactors.find((factor) => factor.strategy === "email_code");
  const attemptIdentifier = mode === "sign-in" && signIn.identifier ? normalizeAuthEmail(signIn.identifier) : "";
  const secondFactorEmail =
    mode === "sign-in" && isValidAuthEmail(normalizeAuthEmail(identifier))
      ? normalizeAuthEmail(identifier)
      : attemptIdentifier && isValidAuthEmail(attemptIdentifier)
        ? attemptIdentifier
        : emailCodeFactor && "safeIdentifier" in emailCodeFactor
          ? emailCodeFactor.safeIdentifier
          : "";

  const headings: Record<Step, { title: string; sub: React.ReactNode }> = {
    start:
      mode === "sign-in"
        ? { title: "Welcome back", sub: "Sign in to your queues, bookings and attendance." }
        : { title: "Create your account", sub: "Set up your first queue in minutes. No card needed to start." },
    verify: { title: "Check your email", sub: <>Enter the 6 digit code sent to <strong>{identifier}</strong>.</> },
    "complete-profile": { title: "Complete your profile", sub: "Google gave us most of your details. Add what is missing to finish your account." },
    "second-factor": { title: "One more check", sub: "For your security, enter the verification code for your account." },
    "reset-code": { title: "Reset your password", sub: <>Enter the 6 digit code sent to <strong>{identifier}</strong>.</> },
    "reset-password": { title: "Set a new password", sub: "Choose a new password for your account." },
    task: { title: "One more step", sub: "Your account needs one more step before you continue." },
  };

  const submitLabel =
    step === "verify" || step === "reset-code"
      ? "Verify and continue"
      : step === "complete-profile"
        ? "Finish creating account"
        : step === "second-factor"
          ? "Verify and sign in"
          : step === "reset-password"
            ? "Set password and sign in"
            : mode === "sign-in"
              ? method === "code"
                ? "Send sign-in code"
                : "Sign in"
              : "Create account";

  return (
    <div className={`${styles.card} ${styles.cardGlass}`}>
      <h1 className={styles.title}>{headings[step].title}</h1>
      <p className={styles.sub}>{headings[step].sub}</p>

      {selectedPlan && step === "start" ? (
        <p className={styles.planNotice} role="note">
          Selected plan: <strong>{selectedPlan}</strong> — create your account first; you can confirm or change your plan after setup.
        </p>
      ) : null}

      {step === "task" ? (
        <div className={styles.taskBlock}>
          <p>Use the button below to continue. If your organisation asked you to complete a step first, it will appear there.</p>
          <Link className={styles.primaryButton} href={returnTo}>
            Continue <ArrowRight size={18} aria-hidden="true" />
          </Link>
          <button type="button" className={styles.methodToggle} onClick={restart}>
            Back to {mode === "sign-in" ? "sign in" : "create account"}
          </button>
        </div>
      ) : (
        <form onSubmit={submit} noValidate className={styles.form}>
          {step === "start" ? (
            <>
              <button type="button" className={styles.googleButton} disabled={socialBusy || busy} onClick={authenticateWithGoogle}>
                <span className={styles.googleMark} aria-hidden="true">G</span>
                {socialBusy ? "Opening Google…" : "Continue with Google"}
              </button>
              <div className={styles.divider}>
                <span>{mode === "sign-in" ? "OR" : "OR WITH EMAIL"}</span>
              </div>

              {mode === "sign-up" ? (
                <>
                  <div className={styles.twoCol}>
                    <div>
                      <label className={styles.label} htmlFor="auth-first-name">First name</label>
                      <div className={styles.inputShell}>
                        <User size={18} aria-hidden="true" />
                        <input id="auth-first-name" autoComplete="given-name" required value={firstName} onChange={(e) => { setFirstName(e.target.value); if (error) setError(""); }} placeholder="Adaeze" />
                      </div>
                    </div>
                    <div>
                      <label className={styles.label} htmlFor="auth-last-name">Last name</label>
                      <div className={styles.inputShell}>
                        <input id="auth-last-name" autoComplete="family-name" required value={lastName} onChange={(e) => { setLastName(e.target.value); if (error) setError(""); }} placeholder="Okafor" />
                      </div>
                    </div>
                  </div>

                  <label className={styles.label} htmlFor="auth-email">Email address</label>
                  <div className={styles.inputShell} data-invalid={Boolean(error) ? "true" : undefined}>
                    <Mail size={18} aria-hidden="true" />
                    <input id="auth-email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} required value={identifier} onChange={(e) => { setIdentifier(e.target.value); if (error) setError(""); }} placeholder="you@youremail.com" />
                  </div>

                  <label className={styles.label} htmlFor="auth-username">Username</label>
                  <div className={styles.inputShell}>
                    <input id="auth-username" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} required value={username} onChange={(e) => { setUsername(e.target.value); if (error) setError(""); }} placeholder="adaeze.okafor" />
                  </div>

                  <label className={styles.label} htmlFor="auth-password">Password</label>
                  <div className={styles.inputShell}>
                    <LockKeyhole size={18} aria-hidden="true" />
                    <input id="auth-password" type="password" autoComplete="new-password" required value={password} onChange={(e) => { setPassword(e.target.value); if (error) setError(""); }} placeholder="••••••••" />
                  </div>
                  {password ? (
                    <div className={styles.strength} aria-live="polite">
                      <div className={styles.strengthBar}>
                        {[1, 2, 3, 4].map((n) => (
                          <i key={n} data-on={strength.score >= n ? "true" : undefined} />
                        ))}
                      </div>
                      <span>
                        {strength.label} — {strength.hint}
                      </span>
                    </div>
                  ) : null}

                  <label className={styles.label} htmlFor="auth-confirm">Confirm password</label>
                  <div className={styles.inputShell}>
                    <LockKeyhole size={18} aria-hidden="true" />
                    <input id="auth-confirm" type="password" autoComplete="new-password" required value={confirmPassword} onChange={(e) => { setConfirmPassword(e.target.value); if (error) setError(""); }} placeholder="••••••••" />
                  </div>

                  <label className={styles.check}>
                    <input type="checkbox" checked={agreed} onChange={(e) => { setAgreed(e.target.checked); if (error) setError(""); }} />
                    <span>
                      I agree to the Terms of Service and <Link href="/privacy">Privacy Policy</Link>, and I accept the use of cookies as described in the{" "}
                      <Link href="/privacy">Cookie Policy</Link>.
                    </span>
                  </label>
                </>
              ) : (
                <>
                  <label className={styles.label} htmlFor="auth-identifier">Email address or username</label>
                  <div className={styles.inputShell} data-invalid={Boolean(error) ? "true" : undefined}>
                    <Mail size={18} aria-hidden="true" />
                    <input
                      id="auth-identifier"
                      type="text"
                      inputMode="email"
                      autoComplete="username"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      required
                      autoFocus
                      value={identifier}
                      onChange={(e) => {
                        setIdentifier(e.target.value);
                        if (error) setError("");
                      }}
                      placeholder="you@youremail.com"
                    />
                  </div>

                  {method === "password" ? (
                    <>
                      <label className={styles.label} htmlFor="auth-password">Password</label>
                      <div className={styles.inputShell}>
                        <LockKeyhole size={18} aria-hidden="true" />
                        <input id="auth-password" type="password" autoComplete="current-password" required value={password} onChange={(e) => { setPassword(e.target.value); if (error) setError(""); }} placeholder="••••••••" />
                      </div>
                      <button
                        type="button"
                        className={styles.forgot}
                        disabled={busy}
                        onClick={() => {
                          setBusy(true);
                          setError("");
                          startPasswordReset()
                            .catch((cause) => setError(authErrorMessage(cause, "sign-in")))
                            .finally(() => setBusy(false));
                        }}
                      >
                        Forgot password?
                      </button>
                    </>
                  ) : null}
                </>
              )}
              <div id="clerk-captcha" />
            </>
          ) : null}

          {step === "complete-profile" ? (
            <>
              {missing.includes("first_name") ? (
                <>
                  <label className={styles.label} htmlFor="cp-first-name">First name</label>
                  <div className={styles.inputShell}>
                    <User size={18} aria-hidden="true" />
                    <input id="cp-first-name" autoComplete="given-name" required value={firstName} onChange={(e) => { setFirstName(e.target.value); if (error) setError(""); }} />
                  </div>
                </>
              ) : null}
              {missing.includes("last_name") ? (
                <>
                  <label className={styles.label} htmlFor="cp-last-name">Last name</label>
                  <div className={styles.inputShell}>
                    <input id="cp-last-name" autoComplete="family-name" required value={lastName} onChange={(e) => { setLastName(e.target.value); if (error) setError(""); }} />
                  </div>
                </>
              ) : null}
              {missing.includes("username") ? (
                <>
                  <label className={styles.label} htmlFor="cp-username">Username</label>
                  <div className={styles.inputShell}>
                    <input id="cp-username" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} required value={username} onChange={(e) => { setUsername(e.target.value); if (error) setError(""); }} placeholder="adaeze.okafor" />
                  </div>
                </>
              ) : null}
              {missing.includes("email_address") ? (
                <>
                  <label className={styles.label} htmlFor="cp-email">Email address</label>
                  <div className={styles.inputShell}>
                    <Mail size={18} aria-hidden="true" />
                    <input id="cp-email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} required value={identifier} onChange={(e) => { setIdentifier(e.target.value); if (error) setError(""); }} placeholder="you@youremail.com" />
                  </div>
                </>
              ) : null}
              {missing.includes("password") ? (
                <>
                  <label className={styles.label} htmlFor="cp-password">Password</label>
                  <div className={styles.inputShell}>
                    <LockKeyhole size={18} aria-hidden="true" />
                    <input id="cp-password" type="password" autoComplete="new-password" required value={password} onChange={(e) => { setPassword(e.target.value); if (error) setError(""); }} placeholder="••••••••" />
                  </div>
                  <label className={styles.label} htmlFor="cp-confirm">Confirm password</label>
                  <div className={styles.inputShell}>
                    <LockKeyhole size={18} aria-hidden="true" />
                    <input id="cp-confirm" type="password" autoComplete="new-password" required value={confirmPassword} onChange={(e) => { setConfirmPassword(e.target.value); if (error) setError(""); }} placeholder="••••••••" />
                  </div>
                </>
              ) : null}
            </>
          ) : null}

          {step === "verify" || step === "reset-code" ? (
            <div className={styles.codeBlock}>
              <div className={styles.codeBadge} aria-hidden="true">
                <Mail size={26} />
              </div>
              <p className={styles.codeDestination}>
                Code sent to <strong>{identifier}</strong>
              </p>
              <label className={styles.label} htmlFor="auth-code">Verification code</label>
              <CodeInput
                id="auth-code"
                groupLabel="6 digit verification code"
                value={code}
                onChange={(next) => {
                  setCode(next);
                  if (error) setError("");
                  if (verified) setVerified(false);
                }}
                onComplete={(full) => {
                  void runFlow(full);
                }}
                disabled={busy || verified}
                invalid={Boolean(error)}
                success={verified}
                shakeKey={shakeKey}
                describedBy={error ? "auth-error" : undefined}
                autoFocus
              />
              {verified ? (
                <p className={styles.verifiedPill} role="status">
                  <Check size={15} aria-hidden="true" /> Verified
                </p>
              ) : null}
              <p className={styles.resendLine}>
                {resendSeconds > 0 ? (
                  <>
                    Didn’t get a code? Resend in {formatResendClock(resendSeconds)}
                  </>
                ) : (
                  <>
                    Didn’t get a code?{" "}
                    <button type="button" className={styles.resendButton} disabled={busy} onClick={resend}>
                      Resend code
                    </button>
                  </>
                )}
              </p>
            </div>
          ) : null}

          {step === "second-factor" ? (
            <div className={styles.codeBlock}>
              {secondFactors.length > 1 ? (
                <div className={styles.mfaTabs} role="tablist" aria-label="Verification method">
                  {secondFactors.some((f) => f.strategy === "email_code") ? (
                    <button type="button" data-active={mfaStrategy === "email_code" ? "true" : undefined} onClick={() => switchMfaStrategy("email_code")}>
                      Email code
                    </button>
                  ) : null}
                  {secondFactors.some((f) => f.strategy === "totp") ? (
                    <button type="button" data-active={mfaStrategy === "totp" ? "true" : undefined} onClick={() => switchMfaStrategy("totp")}>
                      Authenticator app
                    </button>
                  ) : null}
                  {secondFactors.some((f) => f.strategy === "backup_code") ? (
                    <button type="button" data-active={mfaStrategy === "backup_code" ? "true" : undefined} onClick={() => switchMfaStrategy("backup_code")}>
                      Backup code
                    </button>
                  ) : null}
                </div>
              ) : null}
              {mfaStrategy === "email_code" && secondFactorEmail ? (
                <>
                  <div className={styles.codeBadge} aria-hidden="true">
                    <Mail size={26} />
                  </div>
                  <p className={styles.codeDestination}>
                    Code sent to <strong>{secondFactorEmail}</strong>
                  </p>
                </>
              ) : null}
              <label className={styles.label} htmlFor="auth-mfa-code">
                {mfaStrategy === "totp" ? "Authenticator code" : mfaStrategy === "backup_code" ? "Backup code" : "Verification code"}
              </label>
              {mfaStrategy === "backup_code" ? (
                // A backup code is one alphanumeric string, not six
                // digits, so it keeps a single wide field, styled in
                // the same glass language as the digit boxes.
                <input
                  id="auth-mfa-code"
                  className={styles.codeInput}
                  data-invalid={Boolean(error) ? "true" : undefined}
                  aria-describedby={error ? "auth-error" : undefined}
                  aria-invalid={Boolean(error)}
                  inputMode="text"
                  autoComplete="one-time-code"
                  required
                  autoFocus
                  disabled={busy || verified}
                  value={code}
                  onChange={(e) => {
                    setCode(e.target.value);
                    if (error) setError("");
                    if (verified) setVerified(false);
                  }}
                  placeholder="••••••"
                />
              ) : (
                <CodeInput
                  id="auth-mfa-code"
                  groupLabel="6 digit verification code"
                  value={code}
                  onChange={(next) => {
                    setCode(next);
                    if (error) setError("");
                    if (verified) setVerified(false);
                  }}
                  onComplete={(full) => {
                    void runFlow(full);
                  }}
                  disabled={busy || verified}
                  invalid={Boolean(error)}
                  success={verified}
                  shakeKey={shakeKey}
                  describedBy={error ? "auth-error" : undefined}
                  autoFocus
                />
              )}
              {verified ? (
                <p className={styles.verifiedPill} role="status">
                  <Check size={15} aria-hidden="true" /> Verified
                </p>
              ) : null}
            </div>
          ) : null}

          {step === "reset-password" ? (
            <>
              <label className={styles.label} htmlFor="reset-password">New password</label>
              <div className={styles.inputShell}>
                <LockKeyhole size={18} aria-hidden="true" />
                <input id="reset-password" type="password" autoComplete="new-password" required value={password} onChange={(e) => { setPassword(e.target.value); if (error) setError(""); }} placeholder="••••••••" />
              </div>
              <label className={styles.label} htmlFor="reset-confirm">Confirm new password</label>
              <div className={styles.inputShell}>
                <LockKeyhole size={18} aria-hidden="true" />
                <input id="reset-confirm" type="password" autoComplete="new-password" required value={confirmPassword} onChange={(e) => { setConfirmPassword(e.target.value); if (error) setError(""); }} placeholder="••••••••" />
              </div>
            </>
          ) : null}

          <div id="auth-error" className={styles.error} role={error ? "alert" : undefined} aria-live="polite">
            {error}
          </div>

          <button className={verified ? `${styles.primaryButton} ${styles.primaryButtonSuccess}` : styles.primaryButton} type="submit" disabled={busy || socialBusy}>
            {verified ? (
              <>
                <span className={styles.buttonCheck} aria-hidden="true">
                  <Check size={22} />
                </span>
                Verified
              </>
            ) : (
              <>
                {busy ? "One moment…" : submitLabel} {!busy ? <ArrowRight size={18} aria-hidden="true" /> : null}
              </>
            )}
          </button>
        </form>
      )}

      {step === "verify" || step === "reset-code" || step === "second-factor" || step === "complete-profile" ? (
        <div className={styles.inlineActions}>
          {step === "second-factor" && mfaStrategy === "email_code" ? (
            <button type="button" disabled={busy} onClick={resend}>
              Resend code
            </button>
          ) : null}
          {step === "complete-profile" ? (
            <button type="button" disabled={busy} onClick={restart}>
              Start over
            </button>
          ) : mfaStrategy === "email_code" || step !== "second-factor" ? (
            <button type="button" disabled={busy} onClick={editEmail}>
              Edit email
            </button>
          ) : null}
        </div>
      ) : null}

      {step === "start" && mode === "sign-in" ? (
        <button type="button" className={styles.methodToggle} onClick={() => { setMethod(method === "password" ? "code" : "password"); setError(""); }}>
          {method === "password" ? "Use email code instead" : "Use password instead"}
        </button>
      ) : null}

      {step === "start" || step === "verify" || step === "reset-code" || step === "reset-password" ? (
        <p className={styles.switchLine}>
          {mode === "sign-in" ? "Don’t have an account?" : "Already have an account?"}{" "}
          <Link href={`/${other}?redirect_url=${encodeURIComponent(returnTo)}`}>{mode === "sign-in" ? "Create account" : "Sign in instead"}</Link>
        </p>
      ) : null}

      {step === "start" && mode === "sign-in" ? (
        <p className={styles.legal}>
          By continuing, you agree to our Terms of Service
          <br />
          and <Link href="/privacy">Privacy Policy</Link>
        </p>
      ) : null}
    </div>
  );
}

function AuthFormLoading() {
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 12000);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div className={styles.loader} aria-busy="true">
      <div className={styles.loaderTile} aria-hidden="true">
        <Image
          className={styles.loaderMark}
          src={TURNMARK_ASSETS.branding.symbol.src}
          width={TURNMARK_ASSETS.branding.symbol.width}
          height={TURNMARK_ASSETS.branding.symbol.height}
          alt=""
        />
      </div>
      <p className={styles.loaderTitle}>{slow ? "Secure sign-in is taking longer than expected." : "Connecting secure sign-in…"}</p>
      <p className={styles.loaderSub}>One moment while we fetch your desk.</p>
      <div className={styles.loaderBar} aria-hidden="true">
        <i />
      </div>
      {slow ? (
        <button className={styles.methodToggle} type="button" onClick={() => window.location.reload()}>
          Try again
        </button>
      ) : null}
    </div>
  );
}

export function AuthForm({ mode }: { mode: "sign-in" | "sign-up" }) {
  return (
    <div className={styles.root}>
      <ClerkLoading>
        <AuthFormLoading />
      </ClerkLoading>
      <ClerkFailed>
        <div className={`${styles.card} ${styles.cardGlass}`} role="alert">
          <h1 className={styles.title}>Sign-in is temporarily unavailable</h1>
          <p className={styles.sub}>Please check your connection and try again.</p>
          <button className={styles.primaryButton} type="button" onClick={() => window.location.reload()}>
            Try again
          </button>
        </div>
      </ClerkFailed>
      <ClerkLoaded>
        <Suspense fallback={<AuthFormLoading />}>
          <AuthFormInner mode={mode} />
        </Suspense>
      </ClerkLoaded>
    </div>
  );
}
