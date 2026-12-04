import React from 'react';

/** Props of the layout glyphs, drawn on a 24px grid and scaled to `size`. */
export interface LayoutGlyphProps {
  /** Width and height in pixels; 16 matches @grafana/ui's `md` icons. */
  size?: number;
}

function Glyph({ size = 16, children }: LayoutGlyphProps & { children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/** Lucide's panels-top-left: the Grafana Assistant's "Change layout" glyph. */
export function PanelsTopLeftIcon(props: LayoutGlyphProps) {
  return (
    <Glyph {...props}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M3 9h18M9 21V9" />
    </Glyph>
  );
}

/** A frame with a small panel floating inside it: the Grafana Assistant's "Floating" layout glyph. */
export function PanelFloatingIcon(props: LayoutGlyphProps) {
  return (
    <Glyph {...props}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <rect width="7" height="6" x="11" y="12" rx="1" />
    </Glyph>
  );
}
