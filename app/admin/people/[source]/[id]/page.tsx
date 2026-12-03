import Link from "next/link";
import { notFound } from "next/navigation";
import { getPersonDetail, type PersonSource, type Row } from "@/lib/admin/queries";
import { formatAdminNumber } from "@/lib/admin/format";
import { PageHead, Panel, RecordFields, StatCards } from "../../../ui";
import styles from "../../../admin.module.css";

export const dynamic = "force-dynamic";

const SOURCES: PersonSource[] = ["staff", "student", "team"];

function str(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export default async function AdminPersonDetailPage({
  params,
}: {
  params: Promise<{ source: string; id: string }>;
}) {
  const { source, id } = await params;
  if (!SOURCES.includes(source as PersonSource)) notFound();
  const detail = await getPersonDetail(source as PersonSource, id);
  if (!detail) notFound();

  if (detail.source === "team") {
    return (
      <>
        <PageHead
          eyebrow={<Link href="/admin/people">People</Link>}
          title={str(detail.record, "full_name") ?? "Team member"}
          subtitle={`Team profile · ${str(detail.record, "role_title") ?? ""}`}
        />
        <Panel title="Team profile record">
          <RecordFields record={detail.record} />
        </Panel>
      </>
    );
  }

  if (detail.source === "staff") {
    const name = (detail.person && str(detail.person, "full_name")) ?? "Staff member";
    return (
      <>
        <PageHead
          eyebrow={<Link href="/admin/people">People</Link>}
          title={name}
          subtitle={[
            "Organisation staff",
            str(detail.record, "role"),
            detail.organisationName,
          ]
            .filter(Boolean)
            .join(" · ")}
        />
        <Panel
          title="Membership record"
          sub={
            detail.organisationName ? (
              <>
                Member of <Link href={`/admin/organisations/${str(detail.record, "business_id") ?? ""}`}>{detail.organisationName}</Link>
              </>
            ) : undefined
          }
        >
          <RecordFields record={detail.record} />
        </Panel>
        <Panel title="Person record" sub="The matched record from the people directory, when one exists.">
          {detail.person ? (
            <RecordFields record={detail.person} />
          ) : (
            <p className={styles.empty}>No matching people record for this member.</p>
          )}
        </Panel>
      </>
    );
  }

  const name = (detail.person && str(detail.person, "full_name")) ?? "Student";
  return (
    <>
      <PageHead
        eyebrow={<Link href="/admin/people">People</Link>}
        title={name}
        subtitle={[
          "Student",
          str(detail.record, "matric_number"),
          detail.departmentName,
          detail.organisationName,
        ]
          .filter(Boolean)
          .join(" · ")}
      />
      <StatCards
        label="Student activity"
        items={[
          { label: "Attendance records", value: formatAdminNumber(detail.attendanceCount) },
          { label: "Assignment submissions", value: formatAdminNumber(detail.submissionCount) },
          { label: "Level", value: str(detail.record, "level") ?? "—" },
        ]}
      />
      <Panel
        title="Student profile"
        sub={
          detail.organisationName ? (
            <>
              At <Link href={`/admin/organisations/${str(detail.record, "organization_id") ?? ""}`}>{detail.organisationName}</Link>
              {detail.departmentName ? ` · ${detail.departmentName}` : ""}
            </>
          ) : undefined
        }
      >
        <RecordFields record={detail.record} />
      </Panel>
      <Panel title="Person record">
        {detail.person ? (
          <RecordFields record={detail.person} />
        ) : (
          <p className={styles.empty}>No matching people record for this student.</p>
        )}
      </Panel>
    </>
  );
}
