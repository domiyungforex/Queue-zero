import Link from "next/link";
import { ADMIN_PAGE_SIZE, listPeople, type PersonSource } from "@/lib/admin/queries";
import { formatAdminDate, formatAdminNumber, parsePageParam, pageHref } from "@/lib/admin/format";
import { FilterChips, PageHead, Pager, StatCards } from "../ui";
import styles from "../admin.module.css";

export const dynamic = "force-dynamic";

const TYPES: Array<{ value: PersonSource | ""; label: string }> = [
  { value: "", label: "Everyone" },
  { value: "staff", label: "Staff" },
  { value: "student", label: "Students" },
  { value: "team", label: "Team" },
];

export default async function AdminPeoplePage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; type?: string; page?: string }>;
}) {
  const params = await searchParams;
  const search = typeof params.q === "string" ? params.q : "";
  const typeParam = typeof params.type === "string" ? params.type : "";
  const type = (["staff", "student", "team"] as const).includes(typeParam as PersonSource)
    ? (typeParam as PersonSource)
    : null;
  const page = parsePageParam(params.page);
  const result = await listPeople({ search, type, page });

  return (
    <>
      <PageHead
        eyebrow="Platform Admin"
        title="People"
        subtitle={
          result === null
            ? "Every individual on Turnmark: staff, students and team."
            : `${result.total} ${type ? `${type} ` : ""}record${result.total === 1 ? "" : "s"}${search ? ` matching “${search}”` : ""}.`
        }
      />

      {result ? (
        <StatCards
          label="People by type"
          items={[
            { label: "Staff (organisation members)", value: formatAdminNumber(result.counts.staff) },
            { label: "Students", value: formatAdminNumber(result.counts.student) },
            { label: "Team profiles", value: formatAdminNumber(result.counts.team) },
          ]}
        />
      ) : null}

      <form className={styles.searchRow} method="get" action="/admin/people">
        <input
          className={styles.searchInput}
          type="search"
          name="q"
          defaultValue={search}
          placeholder="Search by name, matric number or user id…"
          aria-label="Search people"
        />
        {type ? <input type="hidden" name="type" value={type} /> : null}
        <button className={styles.searchButton} type="submit">
          Search
        </button>
      </form>

      <FilterChips
        label="Filter people by type"
        items={TYPES.map((entry) => ({
          label: entry.label,
          href: pageHref("/admin/people", { q: search, type: entry.value }, 1),
          active: (type ?? "") === entry.value,
        }))}
      />

      <section className={styles.panel}>
        {result === null ? (
          <p className={styles.empty}>People could not be loaded right now.</p>
        ) : result.rows.length === 0 ? (
          <p className={styles.empty}>No people match this search.</p>
        ) : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Type</th>
                  <th>Organisation</th>
                  <th>Role</th>
                  <th>Contact</th>
                  <th>Reference</th>
                  <th>Joined</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((person) => (
                  <tr key={person.key}>
                    <td>
                      <Link href={`/admin/people/${person.source}/${person.id}`}>{person.name}</Link>
                    </td>
                    <td>
                      <span className={styles.badge}>{person.source}</span>
                    </td>
                    <td>
                      {person.organisationId ? (
                        <Link href={`/admin/organisations/${person.organisationId}`}>{person.organisationName ?? "Organisation"}</Link>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>{person.role ?? "—"}</td>
                    <td>{person.contact ?? "—"}</td>
                    <td>{person.meta ?? "—"}</td>
                    <td>{formatAdminDate(person.joinedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {result ? (
          <Pager
            basePath="/admin/people"
            params={{ q: search, type: type ?? "" }}
            page={page}
            total={result.total}
            pageSize={ADMIN_PAGE_SIZE}
          />
        ) : null}
      </section>
    </>
  );
}
