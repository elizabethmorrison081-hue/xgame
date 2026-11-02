import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { AuthShell } from '@/components/auth/auth-shell';
import { FormSkeleton } from '@/components/auth/form-skeleton';
import { LoginForm } from '@/components/auth/login-form';

export const metadata: Metadata = {
  title: 'Log in',
};

export default function LoginPage() {
  return (
    <AuthShell
      title="Welcome back"
      subtitle="Log in with your phone number and password."
      footer={
        <>
          <p className="font-body-md text-body-md text-on-surface-variant">
            New to XGAME?{' '}
            <Link href="/signup" className="text-primary font-bold">
              Create an account
            </Link>
          </p>
          <Link href="/support" className="font-label-md text-label-md text-secondary">
            Forgot your password? Contact support
          </Link>
        </>
      }
    >
      <Suspense fallback={<FormSkeleton fields={2} />}>
        <LoginForm />
      </Suspense>
    </AuthShell>
  );
}
