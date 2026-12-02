/**
 * Allowlist of public tables the platform admin Data Explorer may read.
 *
 * Derived from the CREATE TABLE statements in supabase/migrations/*.sql
 * (every `create table public.<name>` across all migration files, sorted),
 * plus platform_admins, which is created by
 * 20261202000000_platform_admins.sql. When a migration adds a table, add its
 * name here in the same change.
 *
 * The explorer validates the requested table against this list before any
 * query is built, so a URL can never reach an arbitrary identifier.
 */
export const ADMIN_TABLES = [
  "academic_semesters",
  "academic_settings",
  "ai_risk_assessments",
  "answer_keys",
  "appointments",
  "assignment_attachments",
  "assignment_group_members",
  "assignment_groups",
  "assignment_ingestion_jobs",
  "assignment_payments",
  "assignment_questions",
  "assignment_recipients",
  "assignment_submissions",
  "assignment_versions",
  "assignments",
  "attendance_device_uses",
  "attendance_flags",
  "attendance_identity_lookups",
  "attendance_notification_deliveries",
  "attendance_qr_nonces",
  "attendance_records",
  "attendance_scan_requests",
  "attendance_submission_limits",
  "billing_checkouts",
  "booking_events",
  "booking_settings",
  "bookings",
  "business_events",
  "business_members",
  "businesses",
  "class_lecturers",
  "class_roster",
  "class_sessions",
  "course_audiences",
  "course_lecturers",
  "course_students",
  "courses",
  "credit_transactions",
  "departments",
  "document_processing_jobs",
  "faculties",
  "financial_ledger",
  "grade_reviews",
  "gradebook_entries",
  "grading_audit_logs",
  "grading_results",
  "institution_invitations",
  "institution_services",
  "locations",
  "marking_rubrics",
  "notifications",
  "operations_events",
  "organization_units",
  "organization_workspace_profiles",
  "payout_bank_accounts",
  "people",
  "plan_entitlements",
  "plan_prices",
  "plans",
  "platform_admins",
  "presence_events",
  "professional_workspace_profiles",
  "push_subscriptions",
  "question_bank_items",
  "queue_call_requests",
  "queue_daily_counters",
  "queue_join_rate_limits",
  "queue_join_requests",
  "queue_operation_requests",
  "queue_staff_assignments",
  "queues",
  "referral_attributions",
  "referral_codes",
  "registered_devices",
  "school_profiles",
  "sessions",
  "similarity_matches",
  "site_inquiries",
  "stored_images",
  "student_semester_allowances",
  "student_submission_allowances",
  "submission_fee_configs",
  "submission_files",
  "submission_versions",
  "subscriptions",
  "team_profiles",
  "ticket_events",
  "tickets",
  "unit_memberships",
  "webhook_events",
  "withdrawal_requests",
  "workspace_notification_reads",
  "workspace_notifications",
] as const;

export type AdminTable = (typeof ADMIN_TABLES)[number];

const ADMIN_TABLE_SET: ReadonlySet<string> = new Set(ADMIN_TABLES);

/** True only when `value` is exactly one allowlisted public table name. */
export function isAdminTable(value: string): value is AdminTable {
  return ADMIN_TABLE_SET.has(value);
}

/** Sidebar sections, each backed by its Data Explorer tables in this slice. */
export const ADMIN_SECTIONS: ReadonlyArray<{
  label: string;
  tables: readonly AdminTable[];
}> = [
  { label: "People", tables: ["business_members", "school_profiles", "team_profiles", "people"] },
  { label: "Queues and Tickets", tables: ["queues", "tickets", "ticket_events"] },
  { label: "Bookings", tables: ["bookings", "appointments", "booking_events", "booking_settings"] },
  {
    label: "Classes and Attendance",
    tables: ["class_sessions", "attendance_records", "class_roster", "courses", "course_students"],
  },
  {
    label: "Billing",
    tables: ["subscriptions", "plans", "plan_prices", "financial_ledger", "credit_transactions", "billing_checkouts"],
  },
  { label: "Activity", tables: ["operations_events", "business_events", "presence_events"] },
];

/** The section a table belongs to, when it belongs to one. */
export function adminSectionForTable(table: AdminTable) {
  return ADMIN_SECTIONS.find((section) => section.tables.includes(table)) ?? null;
}
