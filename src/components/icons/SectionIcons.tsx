import type { ReactNode } from 'react';

function StrokeIcon({ size = 20, name, children }: { size?: number; name?: string; children: ReactNode }) {
  return (
    <svg
      data-icon={name}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  );
}

export function RecipeBookIcon({ size }: { size?: number }) {
  return (
    <StrokeIcon size={size}>
      <path d="M2 4h6a4 4 0 0 1 4 4v12a3 3 0 0 0-3-3H2z" />
      <path d="M22 4h-6a4 4 0 0 0-4 4v12a3 3 0 0 1 3-3h7z" />
    </StrokeIcon>
  );
}

export function CupboardIcon({ size }: { size?: number }) {
  return (
    <StrokeIcon size={size}>
      <rect x="4" y="3" width="16" height="18" rx="1" />
      <path d="M12 3v18" />
      <path d="M9.5 11v2" />
      <path d="M14.5 11v2" />
    </StrokeIcon>
  );
}

export function CalendarIcon({ size }: { size?: number }) {
  return (
    <StrokeIcon size={size}>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M8 3v4" />
      <path d="M16 3v4" />
      <path d="M3 10h18" />
    </StrokeIcon>
  );
}

export function SearchIcon({ size }: { size?: number }) {
  return (
    <StrokeIcon size={size}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </StrokeIcon>
  );
}

export function BinIcon({ size }: { size?: number }) {
  return (
    <StrokeIcon size={size} name="bin">
      <path d="M4 7h16" />
      <path d="M9 7V4h6v3" />
      <path d="M6 7l1 13h10l1-13" />
      <path d="M10 11v5" />
      <path d="M14 11v5" />
    </StrokeIcon>
  );
}

export function MagicDustIcon({ size }: { size?: number }) {
  return (
    <StrokeIcon size={size} name="magic-dust">
      <path d="m4 20 10-10" />
      <path d="M17 3v4M15 5h4" />
      <path d="M8 4v3M6.5 5.5h3" />
      <path d="M19 13v3M17.5 14.5h3" />
    </StrokeIcon>
  );
}

export function ArrowRightIcon({ size }: { size?: number }) {
  return (
    <StrokeIcon size={size}>
      <path d="M5 12h14" />
      <path d="m13 6 6 6-6 6" />
    </StrokeIcon>
  );
}
