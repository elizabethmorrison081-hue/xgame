'use client';

import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import { setSoundSettings, useSoundSettings } from '@/lib/sound';

/** Header buttons that turn a game's sound effects, and its music where it has some, on and off. */
export function SoundButtons({ music = false }: { music?: boolean }) {
  const settings = useSoundSettings();
  return (
    <>
      {music && (
        <SoundButton
          label="Music"
          on={settings.music}
          icon={settings.music ? 'music_note' : 'music_off'}
          onToggle={() => setSoundSettings({ music: !settings.music })}
        />
      )}
      <SoundButton
        label="Sound effects"
        on={settings.effects}
        icon={settings.effects ? 'volume_up' : 'volume_off'}
        onToggle={() => setSoundSettings({ effects: !settings.effects })}
      />
    </>
  );
}

function SoundButton({ label, on, icon, onToggle }: { label: string; on: boolean; icon: IconName; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on}
      onClick={onToggle}
      className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 hover:bg-surface-variant/40 active:scale-90 transition-all ${on ? 'text-on-surface' : 'text-on-surface-variant/60'}`}
    >
      <Icon name={icon} className="text-[20px]" />
    </button>
  );
}
