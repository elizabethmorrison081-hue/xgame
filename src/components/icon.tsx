import type { CSSProperties } from 'react';
import type { IconName } from './icon-names';

type IconProps = {
  name: IconName;
  className?: string;
  /** Solid variant (Material Symbols FILL axis). */
  filled?: boolean;
  style?: CSSProperties;
};

const FILLED: CSSProperties = { fontVariationSettings: "'FILL' 1" };

export function Icon({ name, className, filled, style }: IconProps) {
  return (
    <span
      aria-hidden="true"
      translate="no"
      className={className ? `material-symbols-outlined ${className}` : 'material-symbols-outlined'}
      style={filled ? { ...FILLED, ...style } : style}
    >
      {name}
    </span>
  );
}
