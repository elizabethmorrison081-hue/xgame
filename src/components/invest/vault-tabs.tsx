'use client';

export type VaultTab = 'pools' | 'mine' | 'history';

const ACTIVE =
  'flex-1 py-2 text-center rounded-full font-label-md text-label-md font-bold transition-all bg-secondary-container text-on-secondary-container shadow-[0_2px_12px_rgba(234,240,255,0.18)]';
const IDLE =
  'flex-1 py-2 text-center rounded-full font-label-md text-label-md font-bold transition-all text-on-surface-variant hover:text-on-surface';

export function VaultTabs({ value, onChange, mineCount }: { value: VaultTab; onChange: (tab: VaultTab) => void; mineCount: number }) {
  const tabs: { id: VaultTab; label: string }[] = [
    { id: 'pools', label: 'Active Pools' },
    { id: 'mine', label: `My Investments (${mineCount})` },
    { id: 'history', label: 'History' },
  ];

  return (
    <div className="flex p-1 bg-surface-container-lowest rounded-full shadow-inner" role="tablist">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={tab.id === value}
          onClick={() => onChange(tab.id)}
          className={tab.id === value ? ACTIVE : IDLE}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
