import Link from "next/link";
import { requireBusinessMembership } from "@/lib/business/membership";
import { EmptyState, PageHeading } from "@/components/ui/workspace";
import { Breadcrumbs } from "@/components/ui/flow";
import { OperatorAssistantChat } from "@/components/operations/assistant-chat";
import { getOperatorScope, operationsDb } from "@/lib/operations/assistant-data";

export default async function OperatorAssistantPage() {
  const membership = await requireBusinessMembership();
  const isStaff = ["owner", "admin", "staff"].includes(membership.role);
  const scope = isStaff ? await getOperatorScope(await operationsDb()) : null;

  return (
    <main className="space-y-6">
      <Breadcrumbs items={[{ label: "Queues", href: "/dashboard/queues" }, { label: "AI Assistant" }]} />
      <PageHeading
        eyebrow="TURNMARK AI"
        title="Operator Assistant"
        description="Ask in plain language and get live answers from your own queues — how many people are waiting, who has waited the longest, today's served and no-show counts, average waits, busiest periods, today's bookings and queue status. The assistant only ever sees this workspace's queues."
        action={
          <Link href="/dashboard/queues" className="button-secondary">
            Back to Queues
          </Link>
        }
      />

      {!isStaff ? (
        <section className="panel p-6">
          <EmptyState
            title="Workspace staff only"
            description="The operator assistant answers questions about this workspace's queues, so it is available to the team that runs them."
          />
        </section>
      ) : scope && scope.queues.length === 0 ? (
        <section className="panel p-6">
          <EmptyState
            title="No queues yet"
            description="Once this workspace has a queue, you can ask the assistant how many people are waiting, who has waited the longest, and how the day is going."
          />
        </section>
      ) : scope ? (
        <OperatorAssistantChat
          queues={scope.queues}
          vocabulary={scope.vocabulary}
          businessName={scope.businessName}
        />
      ) : null}
    </main>
  );
}
