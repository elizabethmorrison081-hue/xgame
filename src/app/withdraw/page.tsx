import type { Metadata } from 'next';
import { StackHeader } from '@/components/stack-header';
import { WithdrawFlow } from '@/components/withdraw/withdraw-flow';

export const metadata: Metadata = {
  title: 'Withdraw',
};

export default function WithdrawPage() {
  return (
    <>
      <StackHeader title="Withdraw" />
      <main className="flex flex-col relative w-full pt-16 pb-safe bg-surface min-h-screen">
        <WithdrawFlow />
      </main>
    </>
  );
}
