import { LoginForm } from "@/components/auth/LoginForm";
import { safeNextPath } from "@/lib/auth/config";

export const metadata = { title: "Sign in · ResumeIQ" };

interface LoginPageProps {
  searchParams: { next?: string; error?: string };
}

export default function LoginPage({ searchParams }: LoginPageProps) {
  return <LoginForm nextPath={safeNextPath(searchParams.next)} forbidden={searchParams.error === "forbidden"} />;
}
