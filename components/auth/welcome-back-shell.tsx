import { Brand } from "@/components/ui/brand";
import { CookieConsent } from "@/components/auth/cookie-consent";
import styles from "./welcome-back.module.css";

/**
 * The single Turnmark auth layout: a brand panel on the left and the form
 * on the right (stacked on mobile). Every auth step renders inside this
 * shell, in Turnmark's own design, powered by Clerk underneath.
 */
export function WelcomeBackShell({ children }: { children: React.ReactNode; mode?: "sign-in" | "sign-up" }) {
  return (
    <main id="main" className={styles.page}>
      <section className={styles.brandPanel} aria-label="About TuRnMaRk">
        <Brand priority />
        <div className={styles.brandMid}>
          <h2 className={styles.headline}>
            People flow better with <span className={styles.grad}>TuRnMaRk</span>
          </h2>
          <p className={styles.brandSub}>
            Scan. Join. Leave the line. Your queues, bookings and attendance, live from any phone.
          </p>
          <div className={styles.ticket} aria-hidden="true">
            <div className={styles.ticketHead}>
              <span>Now serving</span>
              <span>Main hall</span>
            </div>
            <p className={styles.ticketNumber}>
              A<span>042</span>
            </p>
            <div className={styles.ticketChips}>
              <span className={`${styles.chip} ${styles.chipLive}`}>Live ticket</span>
              <span className={styles.chip}>3 ahead of you</span>
            </div>
          </div>
        </div>
        <p className={styles.brandFoot}>Trusted at the front desk, every day.</p>
      </section>
      <section className={styles.formSide}>
        <div className={styles.mobileBrand}>
          <Brand priority />
        </div>
        {children}
        <CookieConsent />
      </section>
    </main>
  );
}
