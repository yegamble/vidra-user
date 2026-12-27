import { AccountStandingHeader, AccountStandingView } from "@/components/settings/AccountStandingView";

// The signed-in user's own warnings, suspensions and bans, and where they appeal.
export default function AccountStandingPage() {
  return (
    <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-8">
      <AccountStandingHeader />
      <AccountStandingView />
    </main>
  );
}
