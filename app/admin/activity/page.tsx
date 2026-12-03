import {
  ADMIN_PAGE_SIZE,
  listActivity,
  listOrganisationOptions,
  type ActivitySource,
} from "@/lib/admin/queries";
import { formatAdminDate, pageHref, parsePageParam } from "@/lib/admin/format";
import { FilterChips, PageHead, Pager } from "../ui";
import styles from "../admin.module.css";

export const dynamic = "force-dynamic";

const SOURCES: Array<{ value: ActivitySource | ""; label: string }> = [
  { value: "", label: "All sources" },
  { value: "operations", label: "Operations" },
  { value: "business", label: "Business" },
  { value: "ticket", label: "Tickets" },
];

export default async function AdminActivityPage({
  searchParams,
}: {
  searchParams: Promise<{ source?: string; org?: string; page?: string }>;
}) {
  const params = await searchParams;
  const sourceParam = typeof params.source === "string" ? params.source : "";
  const source = (["operations", "business", "ticket"] as const).includes(sourceParam as ActivitySource)
    ? (sourceParam as ActivitySource)
    : null;
  const orgId = typeof params.org === "string" ? params.org : "";
  const page = parsePageParam(params.page);
  const [result, orgOptions] = await Promise.all([
    listActivity({ source, orgId: orgId || null, page }),
    listOrganisationOptions(),
  ]);

  return (
    <>
      <PageHead
        eyebrow="Platform Admin"
        title="Activity"
        subtitle={
          result === null
            ? "The merged platform event feed."
            : `${result.total} event${result.total === 1 ? "" : "s"}${source ? ` from ${source}` : ""}, newest first.`
        }
      />

      <form className={styles.searchRow} method="get" action="/admin/activity">
        <select className={styles.select} name="org" defaultValue={orgId} aria-label="Filter by organisation">
          <option value="">All organisations</option>
          {(orgOptions ?? []).map((org) => (
            <option key={org.id} value={org.id}>
              {org.name}
            </option>
          ))}
        </select>
        {source ? <input type="hidden" name="source" value={source} /> : null}
        <button className={styles.searchButton} type="submit">
          Filter
        </button>
      </form>

      <FilterChips
        label="Filter activity by source"
        items={SOURCES.map((entry) => ({
          label: entry.label,
          href: pageHref("/admin/activity", { org: orgId, source: entry.value }, 1),
          active: (source ?? "") === entry.value,
        }))}
      />

      <section className={styles.panel}>
        {result === null ? (
          <p className={styles.empty}>Activity could not be loaded right now.</p>
        ) : result.rows.length === 0 ? (
          <p className={styles.empty}>No activity matches these filters.</p>
        ) : (
          <ul className={styles.feed}>
            {result.rows.map((item) => (
              <li key={item.key} className={styles.feedItem}>
                <span className={styles.feedDot} aria-hidden="true" />
                <div>
                  <p className={styles.feedLabel}>{item.label}</p>
                  <p className={styles.feedDetail}>
                    {[item.source, item.detail, item.orgName, formatAdminDate(item.at)]
                      .filter((part) => part && part !== "—")
                      .join(" · ")}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
        {result ? (
          <Pager
            basePath="/admin/activity"
            params={{ source: source ?? "", org: orgId }}
            page={page}
            total={result.total}
            pageSize={ADMIN_PAGE_SIZE}
          />
        ) : null}
      </section>
    </>
  );
}
