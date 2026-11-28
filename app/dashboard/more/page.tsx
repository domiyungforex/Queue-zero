import { redirect } from "next/navigation";

/**
 * The "More" hub was retired: its workspace, manage and account content now
 * lives on the Settings page. Keep old bookmarks and links working by
 * redirecting there (the Settings page owner guard bounces non-owners to
 * the dashboard home, as before).
 */
export default function MorePage() {
  redirect("/dashboard/settings");
}
