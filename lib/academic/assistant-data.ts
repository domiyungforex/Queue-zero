import "server-only";
import { requireBusinessMembership } from "@/lib/business/membership";
import { requireUserId } from "@/lib/auth/server";
import { createJoinSupabaseClient } from "@/lib/db/join-server";
import type { LecturerCourse } from "./assistant";

type Row = Record<string, unknown>;

type UntypedResult = Promise<{ data: Row[] | null; error: unknown }>;
type UntypedQuery = UntypedResult & {
  eq: (col: string, val: unknown) => UntypedQuery;
  neq: (col: string, val: unknown) => UntypedQuery;
  is: (col: string, val: unknown) => UntypedQuery;
  in: (col: string, vals: unknown[]) => UntypedQuery;
  gte: (col: string, val: unknown) => UntypedQuery;
  lt: (col: string, val: unknown) => UntypedQuery;
  order: (col: string, opts?: { ascending: boolean }) => UntypedQuery;
};

export type AssistantDb = {
  from: (table: string) => {
    select: (cols: string) => UntypedQuery;
  };
};

export function assistantDb(): AssistantDb {
  return createJoinSupabaseClient() as unknown as AssistantDb;
}

export interface LecturerScope {
  organizationId: string;
  userId: string;
  role: string;
  courses: LecturerCourse[];
}

/**
 * The courses the signed-in user may ask the assistant about.
 *
 * Mirrors the platform's own access rule (private.school_course_access):
 * owners/admins see every course in their organisation; everyone else sees
 * only the courses where course_lecturers assigns them by clerk user id.
 * Every assistant query is executed against this list and nothing else.
 */
export async function getLecturerScope(db: AssistantDb): Promise<LecturerScope> {
  const membership = await requireBusinessMembership();
  const userId = await requireUserId();
  const organizationId = membership.businessId;
  const managesAll = membership.role === "owner" || membership.role === "admin";

  let courseIds: string[] | null = null;
  if (!managesAll) {
    const { data: links } = await db
      .from("course_lecturers")
      .select("course_id")
      .eq("organization_id", organizationId)
      .eq("clerk_user_id", userId);
    courseIds = (links ?? []).map((l) => String(l.course_id));
    if (courseIds.length === 0) {
      return { organizationId, userId, role: membership.role, courses: [] };
    }
  }

  const courseQuery = db
    .from("courses")
    .select("id,code,title,department_id")
    .eq("organization_id", organizationId);
  const { data: courseRows } = courseIds
    ? await courseQuery.in("id", courseIds)
    : await courseQuery;

  const coursesRaw = (courseRows ?? []) as Array<{
    id: string;
    code: string;
    title: string;
    department_id: string;
  }>;
  if (coursesRaw.length === 0) {
    return { organizationId, userId, role: membership.role, courses: [] };
  }

  const { data: deptRows } = await db
    .from("departments")
    .select("id,name")
    .eq("organization_id", organizationId)
    .in("id", coursesRaw.map((c) => c.department_id));
  const deptName = new Map((deptRows ?? []).map((d) => [String(d.id), String(d.name ?? "")]));

  const courses = coursesRaw
    .map((c) => ({
      id: String(c.id),
      code: String(c.code),
      title: String(c.title),
      departmentName: deptName.get(String(c.department_id)) ?? "",
    }))
    .sort((a, b) => a.code.localeCompare(b.code));

  return { organizationId, userId, role: membership.role, courses };
}

export interface StudentIdentity {
  name: string;
  matric: string;
  level: string;
}

/** Names + matric numbers for a set of school_profiles ids, within one org. */
export async function loadStudentIdentities(
  db: AssistantDb,
  organizationId: string,
  studentIds: string[],
): Promise<Map<string, StudentIdentity>> {
  const out = new Map<string, StudentIdentity>();
  if (studentIds.length === 0) return out;

  const [{ data: profiles }, { data: people }] = await Promise.all([
    db
      .from("school_profiles")
      .select("id,matric_number,level")
      .eq("organization_id", organizationId)
      .in("id", studentIds),
    db
      .from("people")
      .select("id,full_name")
      .eq("organization_id", organizationId)
      .in("id", studentIds),
  ]);

  const names = new Map((people ?? []).map((p) => [String(p.id), String(p.full_name ?? "")]));
  for (const profile of profiles ?? []) {
    const id = String(profile.id);
    out.set(id, {
      name: names.get(id) ?? "Unknown student",
      matric: String(profile.matric_number ?? ""),
      level: String(profile.level ?? ""),
    });
  }
  return out;
}
