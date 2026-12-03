"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  Building2,
  CalendarCheck,
  ClipboardCheck,
  CreditCard,
  Database,
  GraduationCap,
  Layers,
  LayoutDashboard,
  Ticket,
  Users,
  type LucideIcon,
} from "lucide-react";
import styles from "./admin.module.css";

const NAV_ITEMS: ReadonlyArray<{ href: string; label: string; icon: LucideIcon }> = [
  { href: "/admin", label: "Overview", icon: LayoutDashboard },
  { href: "/admin/organisations", label: "Organisations", icon: Building2 },
  { href: "/admin/people", label: "People", icon: Users },
  { href: "/admin/queues", label: "Queues", icon: Layers },
  { href: "/admin/tickets", label: "Tickets", icon: Ticket },
  { href: "/admin/bookings", label: "Bookings", icon: CalendarCheck },
  { href: "/admin/classes", label: "Classes and Attendance", icon: GraduationCap },
  { href: "/admin/assignments", label: "Assignments", icon: ClipboardCheck },
  { href: "/admin/billing", label: "Billing", icon: CreditCard },
  { href: "/admin/activity", label: "Activity", icon: Activity },
  { href: "/admin/data", label: "All Data", icon: Database },
];

export function AdminNav() {
  const pathname = usePathname();
  const isActive = (href: string) =>
    href === "/admin" ? pathname === "/admin" : pathname === href || pathname.startsWith(`${href}/`);

  return (
    <nav className={styles.nav} aria-label="Platform admin">
      {NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            className={`${styles.navLink} ${isActive(item.href) ? styles.navLinkActive : ""}`}
            aria-current={isActive(item.href) ? "page" : undefined}
            title={item.label}
          >
            <Icon size={20} aria-hidden="true" />
            <span className={styles.navLabel}>{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
