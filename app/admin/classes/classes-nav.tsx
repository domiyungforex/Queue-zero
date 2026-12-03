import { FilterChips } from "../ui";

export function ClassesNav({ active }: { active: "sessions" | "records" | "flags" }) {
  return (
    <FilterChips
      label="Classes and attendance sections"
      items={[
        { label: "Class sessions", href: "/admin/classes", active: active === "sessions" },
        { label: "Attendance records", href: "/admin/classes/records", active: active === "records" },
        { label: "Attendance flags", href: "/admin/classes/flags", active: active === "flags" },
      ]}
    />
  );
}
