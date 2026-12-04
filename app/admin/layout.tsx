import { requirePlatformAdmin } from "@/lib/admin/gate";
import { AdminNav } from "./admin-nav";
import styles from "./admin.module.css";

export const dynamic = "force-dynamic";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const admin = await requirePlatformAdmin();
  const initial = (admin.email?.trim().charAt(0) || "T").toUpperCase();
  return (
    <div className={styles.shell}>
      <aside className={styles.sidebar}>
        <div className={styles.brand}>
          <span className={styles.brandMark} aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
              <path d="M4 12.5 9.5 18 20 6.5" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <span className={styles.brandName}>Turnmark</span>
        </div>
        <AdminNav />
        <div className={styles.avatar} title={admin.email} aria-label={`Signed in as ${admin.email}`}>
          {initial}
        </div>
      </aside>
      <div className={styles.content}>
        <div className={styles.topbar}>
          <span className={styles.topbarBrand}>
            <span className={styles.topbarMark} aria-hidden="true">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
                <path d="M4 12.5 9.5 18 20 6.5" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            Turnmark
          </span>
          <span className={styles.topbarTitle}>Platform Admin</span>
          <div className={styles.topbarRight}>
            <span className={styles.topbarEmail}>{admin.email}</span>
          </div>
        </div>
        <main className={styles.main}>{children}</main>
      </div>
    </div>
  );
}
