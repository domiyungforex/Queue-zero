import {
  ADMIN_PAGE_SIZE,
  listOrganisationsV2,
  SUBSCRIPTION_PLANS,
  SUBSCRIPTION_STATUSES,
} from "@/lib/admin/queries";
import { parsePageParam } from "@/lib/admin/format";
import { OrganisationsTable } from "../organisations-table";
import { PageHead, Pager } from "../ui";
import styles from "../admin.module.css";

export const dynamic = "force-dynamic";

export default async function AdminOrganisationsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; plan?: string; status?: string; page?: string }>;
}) {
  const params = await searchParams;
  const search = typeof params.q === "string" ? params.q : "";
  const plan = typeof params.plan === "string" ? params.plan : "";
  const status = typeof params.status === "string" ? params.status : "";
  const page = parsePageParam(params.page);
  const result = await listOrganisationsV2({ search, plan, status, page });

  return (
    <>
      <PageHead
        eyebrow="Platform Admin"
        title="Organisations"
        subtitle={
          result === null
            ? "Every organisation on Turnmark."
            : `${result.total} organisation${result.total === 1 ? "" : "s"}${search ? ` matching “${search}”` : ""}.`
        }
      />

      <form className={styles.searchRow} method="get" action="/admin/organisations">
        <input
          className={styles.searchInput}
          type="search"
          name="q"
          defaultValue={search}
          placeholder="Search organisations by name…"
          aria-label="Search organisations by name"
        />
        <select className={styles.select} name="plan" defaultValue={plan} aria-label="Filter by plan">
          <option value="">All plans</option>
          {SUBSCRIPTION_PLANS.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
        <select className={styles.select} name="status" defaultValue={status} aria-label="Filter by subscription status">
          <option value="">Any status</option>
          {SUBSCRIPTION_STATUSES.map((value) => (
            <option key={value} value={value}>
              {value.replace("_", " ")}
            </option>
          ))}
        </select>
        <button className={styles.searchButton} type="submit">
          Filter
        </button>
      </form>

      <section className={styles.panel}>
        {result === null ? (
          <p className={styles.empty}>Organisations could not be loaded right now.</p>
        ) : result.rows.length === 0 ? (
          <p className={styles.empty}>No organisations match these filters.</p>
        ) : (
          <OrganisationsTable organisations={result.rows} />
        )}
        {result ? (
          <Pager
            basePath="/admin/organisations"
            params={{ q: search, plan, status }}
            page={page}
            total={result.total}
            pageSize={ADMIN_PAGE_SIZE}
          />
        ) : null}
      </section>
    </>
  );
}
