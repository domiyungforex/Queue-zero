"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ADMIN_SECTIONS } from "@/lib/admin/tables";
import styles from "./admin.module.css";

export function AdminNav() {
  const pathname = usePathname();
  const isActive = (href: string, also: readonly string[] = []) =>
    pathname === href || pathname.startsWith(`${href}/`) || also.some((path) => pathname === path || pathname.startsWith(`${path}/`));

  return (
    <nav className={styles.nav} aria-label="Platform admin">
      <Link href="/admin" className={`${styles.navLink} ${pathname === "/admin" ? styles.navLinkActive : ""}`}>
        Overview
      </Link>
      <Link
        href="/admin/organisations"
        className={`${styles.navLink} ${isActive("/admin/organisations") ? styles.navLinkActive : ""}`}
      >
        Organisations
      </Link>
      {ADMIN_SECTIONS.map((section) => {
        const href = `/admin/data/${section.tables[0]}`;
        const siblings = section.tables.map((table) => `/admin/data/${table}`);
        return (
          <Link
            key={section.label}
            href={href}
            className={`${styles.navLink} ${isActive(href, siblings) ? styles.navLinkActive : ""}`}
          >
            {section.label}
          </Link>
        );
      })}
      <Link
        href="/admin/data"
        className={`${styles.navLink} ${pathname === "/admin/data" ? styles.navLinkActive : ""}`}
      >
        Data Explorer
      </Link>
    </nav>
  );
}
