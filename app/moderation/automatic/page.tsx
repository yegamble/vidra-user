import { RestrictionPreview, RestrictionPreviewHeader } from "@/components/admin/RestrictionPreview";

export default function AutomaticChecksPage() {
  return (
    <main className="min-w-0 flex-1">
      <RestrictionPreviewHeader />
      <RestrictionPreview />
    </main>
  );
}
