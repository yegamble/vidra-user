import { AppealForm } from "@/components/auth/AppealForm";
import { AuthPage, AuthPageHeading } from "@/components/auth/AuthPage";
import { getInstanceConfig } from "@/lib/instance-config.server";

// Where the link in a suspension or ban notice lands, and where a refused
// sign-in sends its owner.
export default async function AppealPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const [{ token }, instance] = await Promise.all([searchParams, getInstanceConfig()]);
  return (
    <AuthPage>
      <AuthPageHeading title="Appeal a decision" instanceName={instance?.name} />
      <AppealForm token={(token ?? "").trim()} />
    </AuthPage>
  );
}
