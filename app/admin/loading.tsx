import styles from "./admin.module.css";

/**
 * Admin loading state: the dark splash. A fixed overlay in near black with
 * a coral glow, the gradient ticket mark, the TURNMARK wordmark and a thin
 * coral progress line, matching the approved v3 loader mockup.
 */
export default function AdminLoading() {
  return (
    <div className={styles.splash} role="status" aria-label="Loading platform admin">
      <span className={styles.splashMark} aria-hidden="true">
        <svg width="42" height="42" viewBox="0 0 24 24" fill="none">
          <path
            d="M5 3.5h14a1.6 1.6 0 0 1 1.6 1.6v2.1a3.4 3.4 0 0 0 0 6.6v5.1a1.6 1.6 0 0 1-1.6 1.6H5a1.6 1.6 0 0 1-1.6-1.6v-5.1a3.4 3.4 0 0 0 0-6.6V5.1A1.6 1.6 0 0 1 5 3.5Z"
            fill="currentColor"
          />
          <path d="M6.8 15.2h10.4" stroke="#ff5a4e" strokeWidth="1.3" strokeLinecap="round" strokeDasharray="0.1 2.6" />
          <path d="M8.6 9h6.8M8.6 11.8h2.9" stroke="#ff5a4e" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
      </span>
      <span className={styles.splashWord} aria-hidden="true">
        TURNMARK
      </span>
      <span className={styles.splashBar} aria-hidden="true">
        <span className={styles.splashBarFill} />
      </span>
      <span className={styles.srOnly}>Loading platform admin</span>
    </div>
  );
}
