import {
  ADMIN_PAGE_SIZE,
  listOrganisationsV2,
  SUBSCRIPTION_PLANS,
  SUBSCRIPTION_STATUSES,
} from "@/lib/admin/queries";
import { pageHref, parsePageParam } from "@/lib/admin/format";
import { OrganisationsTable } from "../organisations-table";
import { FilterChips, PageHead, Pager } from "../ui";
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
        {plan ? <input type="hidden" name="plan" value={plan} /> : null}
        {status ? <input type="hidden" name="status" value={status} /> : null}
        <button className={styles.searchButton} type="submit">
          Search
        </button>
      </form>

      <FilterChips
        label="Filter organisations by plan"
        heading="Plan"
        items={[
          { label: "All plans", href: pageHref("/admin/organisations", { q: search, status }, 1), active: plan === "" },
          ...SUBSCRIPTION_PLANS.map((value) => ({
            label: value,
            href: pageHref("/admin/organisations", { q: search, plan: value, status }, 1),
            active: plan === value,
          })),
        ]}
      />

      <FilterChips
        label="Filter organisations by subscription status"
        heading="Status"
        items={[
          {
            label: "Any status",
            href: pageHref("/admin/organisations", { q: search, plan }, 1),
            active: status === "",
          },
          ...SUBSCRIPTION_STATUSES.map((value) => ({
            label: value.replace("_", " "),
            href: pageHref("/admin/organisations", { q: search, plan, status: value }, 1),
            active: status === value,
          })),
        ]}
      />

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
