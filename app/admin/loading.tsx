import styles from "./admin.module.css";

export default function AdminLoading() {
  return (
    <div className={styles.loadingWrap} role="status">
      <span className={styles.loadingMark} aria-hidden="true">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
          <path d="M4 12.5 9.5 18 20 6.5" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
      Loading platform admin…
    </div>
  );
}
