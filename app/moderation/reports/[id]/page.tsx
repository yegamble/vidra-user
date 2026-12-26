import Link from "next/link";

import { ModerationReport } from "@/components/ModerationQueue";
import { PageHeader } from "@/components/PageHeader";

// One abuse report, for staff: where a report notification or alert email
// lands. The report loads client-side; this server component resolves the id.
export default async function ModerationReportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <main className="min-w-0 flex-1">
      <PageHeader
        above={
          <Link href="/moderation" className="focus-ring mb-4 inline-flex rounded-[10px] text-[15px] font-medium text-accent-text">
            Queues
          </Link>
        }
        title="Report"
      />
      <ModerationReport reportId={id} />
    </main>
  );
}
