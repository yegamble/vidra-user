import { AppealsQueueHeader, AppealsQueueView } from "@/components/AppealsQueueView";

export default function AppealsPage() {
  return (
    <main className="min-w-0 flex-1">
      <AppealsQueueHeader />
      <AppealsQueueView />
    </main>
  );
}
