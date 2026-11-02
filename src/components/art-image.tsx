/* eslint-disable @next/next/no-img-element --
   next/image calls img.decode() on load, which makes Chrome downscale these artworks with a
   different filter than the Stitch design's plain <img>. The files are small originals that
   are served as-is, so a plain <img> loses nothing and renders exactly like the design. */
import type { StaticImageData } from 'next/image';

type ArtImageProps = {
  src: StaticImageData;
  alt: string;
  className?: string;
  /** Load right away (on screen at first paint) instead of when scrolled near. */
  eager?: boolean;
};

/** Design artwork rendered exactly as in the Stitch markup. */
export function ArtImage({ src, alt, className, eager }: ArtImageProps) {
  return <img src={src.src} alt={alt} className={className} loading={eager ? undefined : 'lazy'} />;
}
