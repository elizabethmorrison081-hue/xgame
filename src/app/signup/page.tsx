import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { AuthShell } from '@/components/auth/auth-shell';
import { FormSkeleton } from '@/components/auth/form-skeleton';
import { SignupForm } from '@/components/auth/signup-form';

export const metadata: Metadata = {
  title: 'Sign up',
};

export default function SignupPage() {
  return (
    <AuthShell
      title="Create your account"
      subtitle="Play quick games, buy investment plans and earn daily rewards."
      footer={
        <p className="font-body-md text-body-md text-on-surface-variant">
          Already have an account?{' '}
          <Link href="/login" className="text-primary font-bold">
            Log in
          </Link>
        </p>
      }
    >
      <Suspense fallback={<FormSkeleton fields={4} />}>
        <SignupForm />
      </Suspense>
    </AuthShell>
  );
}
