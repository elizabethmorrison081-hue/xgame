import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';

const STATUS: Record<string, { label: string; icon: IconName; className: string }> = {
  awaiting_payment: { label: 'Awaiting payment', icon: 'hourglass_top', className: 'bg-tertiary-container/25 text-tertiary' },
  pending: { label: 'Under review', icon: 'pending', className: 'bg-surface-container-highest text-on-surface-variant' },
  completed: { label: 'Credited', icon: 'check_circle', className: 'bg-primary/15 text-primary' },
  paid: { label: 'Paid', icon: 'check_circle', className: 'bg-primary/15 text-primary' },
  rejected: { label: 'Rejected', icon: 'cancel', className: 'bg-error-container/40 text-error' },
  cancelled: { label: 'Cancelled', icon: 'cancel', className: 'bg-surface-container-highest text-on-surface-variant' },
};

/** Status badge for a deposit or withdrawal. */
export function StatusPill({ status }: { status: string }) {
  const s = STATUS[status] ?? STATUS.pending;
  return (
    <span className={`px-2 py-0.5 rounded-full ${s.className} font-label-sm text-label-sm font-semibold flex items-center gap-1 whitespace-nowrap`}>
      <Icon name={s.icon} className="text-[12px]" />
      {s.label}
    </span>
  );
}
