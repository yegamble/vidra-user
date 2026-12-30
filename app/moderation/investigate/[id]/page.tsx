import { AccountInvestigation } from "@/components/admin/AccountInvestigation";

// Which accounts seem to belong to the same person, for staff. Loads
// client-side; this server component only resolves the id.
export default async function InvestigatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <main className="min-w-0 flex-1">
      <AccountInvestigation userId={id} />
    </main>
  );
}
