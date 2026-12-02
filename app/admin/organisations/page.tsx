import { listOrganisations } from "@/lib/admin/data";
import { OrganisationsTable } from "../organisations-table";
import styles from "../admin.module.css";

export const dynamic = "force-dynamic";

export default async function AdminOrganisationsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { q } = await searchParams;
  const search = typeof q === "string" ? q : "";
  const result = await listOrganisations(search);

  return (
    <>
      <p className={styles.eyebrow}>Platform Admin</p>
      <h1 className={styles.title}>Organisations</h1>
      <p className={styles.subtitle}>
        {result === null
          ? "Every organisation on Turnmark."
          : `${result.total} organisation${result.total === 1 ? "" : "s"}${search ? ` matching “${search}”` : ""}${
              result.total > result.rows.length ? ` — showing the newest ${result.rows.length}` : ""
            }.`}
      </p>

      <form className={styles.searchRow} method="get" action="/admin/organisations">
        <input
          className={styles.searchInput}
          type="search"
          name="q"
          defaultValue={search}
          placeholder="Search organisations by name…"
          aria-label="Search organisations by name"
        />
        <button className={styles.searchButton} type="submit">
          Search
        </button>
      </form>

      <section className={styles.panel}>
        {result === null ? (
          <p className={styles.empty}>Organisations could not be loaded right now.</p>
        ) : (
          <OrganisationsTable organisations={result.rows} />
        )}
      </section>
    </>
  );
}
