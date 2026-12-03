import { currentUser } from "@clerk/nextjs/server";
import { ShieldCheck } from "lucide-react";
import { AccountForm } from "@/components/dashboard/account-form";
import { EducationHeading } from "@/components/school/education-ui";
import { hasPendingInstitutionInvitation } from "@/lib/account/pending-invitation";
import { requireBusinessMembership } from "@/lib/business/membership";
import styles from "@/components/school/education-pages.module.css";

export default async function AccountPage() {
  // Any workspace role can manage their own account; this page is
  // deliberately not owner or manager gated.
  await requireBusinessMembership();
  const user = await currentUser().catch(() => null);
  const primaryEmail = user?.primaryEmailAddress?.emailAddress ?? null;
  const pendingInvitation = await hasPendingInstitutionInvitation(primaryEmail);

  return (
    <main className={styles.page}>
      <EducationHeading
        eyebrow="ACCOUNT"
        title="My account"
        description="Your personal sign-in details for TuRnMaRk, shared by every workspace you belong to."
      />
      <div className={styles.settingsGrid}>
        <section className={`${styles.panel} ${styles.formWrap}`}>
          <AccountForm pendingInvitation={pendingInvitation} />
        </section>
        <aside className={`${styles.panel} ${styles.note}`}>
          <ShieldCheck size={22} aria-hidden="true" />
          <h2>What changing your email does</h2>
          <p>
            Your classes, queues and workspace access follow your account, not your email address, so they stay
            exactly as they are when your email changes.
          </p>
          <h3>One exception</h3>
          <p>
            A workspace invitation that has not been accepted yet is matched to the email address it was sent to.
            If you change your email first, that invitation stops working and an admin has to send a new one to
            your new address.
          </p>
        </aside>
      </div>
    </main>
  );
}
