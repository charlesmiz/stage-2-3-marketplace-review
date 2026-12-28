import Link from 'next/link';
import { BRAND_CONFIG } from '@/config/brand';

interface ZogbemLogoMarkProps {
  inverted?: boolean;
  className?: string;
}

export function ZogbemLogoMark({
  inverted = false,
  className = 'h-7 w-7 shrink-0',
}: ZogbemLogoMarkProps) {
  const badgeFill = inverted ? '#F5A524' : '#0F2A43';
  const strokeColor = inverted ? '#0F2A43' : '#F5A524';
  const innerRingStroke = inverted ? '#0F2A43' : '#FFFFFF';
  const nodeOuter = '#FFFFFF';
  const nodeInner = '#0F2A43';

  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect x="2" y="2" width="60" height="60" rx="14" fill={badgeFill} />
      <rect
        x="3.5"
        y="3.5"
        width="57"
        height="57"
        rx="12.5"
        stroke={innerRingStroke}
        strokeOpacity="0.14"
        strokeWidth="1.5"
      />
      <path
        d="M19 20H45L19 44H45"
        stroke={strokeColor}
        strokeWidth="6.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="19" cy="20" r="4.75" fill={nodeOuter} />
      <circle cx="19" cy="20" r="1.9" fill={nodeInner} />
      <circle cx="45" cy="44" r="4.75" fill={nodeOuter} />
      <circle cx="45" cy="44" r="1.9" fill={nodeInner} />
    </svg>
  );
}

interface BrandWordmarkProps {
  href?: string;
  inverted?: boolean;
}

export function BrandWordmark({ href = '/', inverted = false }: BrandWordmarkProps) {
  return (
    <Link
      href={href}
      className={`inline-flex items-center gap-2.5 text-lg font-bold tracking-tight whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber ${
        inverted ? 'text-white' : 'text-brand-navy'
      }`}
    >
      <ZogbemLogoMark inverted={inverted} className="h-7 w-7 shrink-0" />
      <span>{BRAND_CONFIG.name}</span>
    </Link>
  );
}
