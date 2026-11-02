import type { Metadata } from 'next';
import { DepositFlow } from '@/components/deposit/deposit-flow';
import { StackHeader } from '@/components/stack-header';

export const metadata: Metadata = {
  title: 'Deposit',
};

export default function DepositPage() {
  return (
    <>
      <StackHeader title="Deposit Flow" />
      <main className="flex flex-col relative w-full pt-16 pb-safe bg-surface min-h-screen">
        <DepositFlow />
      </main>
    </>
  );
}
