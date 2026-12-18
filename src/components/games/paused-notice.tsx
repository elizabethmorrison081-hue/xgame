import Link from 'next/link';
import { Icon } from '@/components/icon';
import type { IconName } from '@/components/icon-names';
import type { PauseReason } from './use-games-catalog';

type Props = {
  /** The game's name, for a paused game. */
  game?: string;
  reason?: PauseReason;
  /** The admin's message for a player whose play is on hold. */
  holdReason?: string | null;
  /** What still works while the game is paused or in maintenance. */
  detail?: string;
  className?: string;
};

/**
 * Shown on a game's page (and the lobby) while no new round can be played: the game is paused by
 * an admin, the player's play is on hold, or the app is in maintenance.
 */
export function PausedNotice({ game = 'This game', reason = 'paused', holdReason, detail, className = '' }: Props) {
  const content: { icon: IconName; title: string; text: string; link: { href: string; label: string } | null } =
    reason === 'held'
      ? {
          icon: 'lock',
          title: 'Playing is on hold for your account',
          text: holdReason?.trim() || 'Please contact support to find out more.',
          link: { href: '/support', label: 'Contact support' },
        }
      : reason === 'maintenance'
        ? {
            icon: 'construction',
            title: 'XGAME is down for maintenance',
            text: detail ?? "New rounds are off until we're done.",
            link: null,
          }
        : {
            icon: 'pause_circle',
            title: `${game} is paused for now`,
            text: detail ?? 'New rounds are off. Please try again a little later.',
            link: { href: '/games', label: 'Other games' },
          };

  return (
    <div role="status" className={`flex items-start gap-space-sm rounded border border-tertiary/40 bg-tertiary-container/10 px-space-md py-space-sm ${className}`}>
      <Icon name={content.icon} className="text-[22px] text-tertiary shrink-0" />
      <div className="flex-1 min-w-0">
        <p className="font-label-lg text-label-lg text-on-surface font-bold">{content.title}</p>
        <p className="font-body-sm text-body-sm text-on-surface-variant whitespace-pre-line break-words">{content.text}</p>
      </div>
      {content.link && (
        <Link href={content.link.href} className="shrink-0 self-center font-label-sm text-label-sm text-secondary font-bold">
          {content.link.label}
        </Link>
      )}
    </div>
  );
}
