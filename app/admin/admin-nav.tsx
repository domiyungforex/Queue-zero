"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import styles from "./admin.module.css";

const NAV_ITEMS: ReadonlyArray<{ href: string; label: string }> = [
  { href: "/admin", label: "Overview" },
  { href: "/admin/organisations", label: "Organisations" },
  { href: "/admin/people", label: "People" },
  { href: "/admin/queues", label: "Queues" },
  { href: "/admin/tickets", label: "Tickets" },
  { href: "/admin/bookings", label: "Bookings" },
  { href: "/admin/classes", label: "Classes and Attendance" },
  { href: "/admin/assignments", label: "Assignments" },
  { href: "/admin/billing", label: "Billing" },
  { href: "/admin/activity", label: "Activity" },
  { href: "/admin/data", label: "All Data" },
];

export function AdminNav() {
  const pathname = usePathname();
  const isActive = (href: string) =>
    href === "/admin" ? pathname === "/admin" : pathname === href || pathname.startsWith(`${href}/`);

  return (
    <nav className={styles.nav} aria-label="Platform admin">
      {NAV_ITEMS.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          className={`${styles.navLink} ${isActive(item.href) ? styles.navLinkActive : ""}`}
          aria-current={isActive(item.href) ? "page" : undefined}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}
