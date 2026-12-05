import Link from "next/link";
import { requireBusinessMembership } from "@/lib/business/membership";
import { EmptyState, PageHeading } from "@/components/ui/workspace";
import { Breadcrumbs } from "@/components/ui/flow";
import { AssistantChat } from "@/components/academic/assistant-chat";
import { assistantDb, getLecturerScope } from "@/lib/academic/assistant-data";

export default async function LecturerAssistantPage() {
  const membership = await requireBusinessMembership();
  const isStaff = ["owner", "admin", "manager", "lecturer"].includes(membership.role);
  const scope = isStaff ? await getLecturerScope(assistantDb()) : null;

  return (
    <main className="space-y-6">
      <Breadcrumbs items={[{ label: "Academic", href: "/dashboard/academic" }, { label: "AI Assistant" }]} />
      <PageHeading
        eyebrow="TURNMARK AI"
        title="Lecturer Assistant"
        description="Ask in plain language and get answers from your own courses — test scores, attendance and class rosters. Ask how many people attended a class, who missed the most sessions, who is at or below an attendance percentage, or ask for the entire semester report (marks plus attendance per student, downloadable as CSV). You can also ask the assistant to prepare a test, homework or attendance session: it drafts the work and saves nothing until you approve it. The assistant only ever sees courses assigned to you."
        action={
          <Link href="/dashboard/academic" className="button-secondary">
            Back to Academic CMS
          </Link>
        }
      />

      {!isStaff ? (
        <section className="panel p-6">
          <EmptyState
            title="Teaching staff only"
            description="The lecturer assistant answers questions about courses you teach, so it is available to lecturers and academic managers."
          />
        </section>
      ) : scope && scope.courses.length === 0 ? (
        <section className="panel p-6">
          <EmptyState
            title="No courses assigned yet"
            description="Once an admin assigns you to a course, you can ask the assistant for its test scores, attendance and roster here."
          />
        </section>
      ) : (
        <AssistantChat courses={scope?.courses ?? []} />
      )}
    </main>
  );
}
