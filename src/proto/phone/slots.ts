import type { ReactNode } from 'react';
import type { BarAddon } from '../bar';

/**
 * Picker round m14r1 "easier on phone, maybe menus" (2026-12-18: "Width overflows on phone, make it easier to use on
 * phone, maybe use menus."): optional pieces a board hands to ProtoA3 / PlayerBar to lay the PHONE widths out
 * differently. Absent (the app) = everything exactly as before. Each piece shows only under 768 px of container width
 * (phone.css); PC widths keep the shell as it is.
 */
export type PhoneBarCtx = { onOpen: () => void; onQueue: () => void; queueOpen: boolean; onSound: () => void; soundOpen: boolean; addon?: BarAddon; /** Opens an artist's page (the playing song's own menu). */ onArtist?: (name: string) => void };
/** `filterRows` (M11 WP2 + WP3): more rows for the "Filters ▾" menu (the saves and your saved filters), given the menu's
 * close and its key (to hang a form from). Absent = the menu as before. */
export type PhoneCardCtx = { nFilters: number; sentOpen: boolean; toggleSentence: () => void; openSheet: (from: HTMLElement) => void; sheetOpen: boolean; filterRows?: (close: () => void, anchor: () => HTMLElement | null) => ReactNode };
export type PhoneTabsCtx = { tabs: { id: string; label: string }[]; tab: string; pick: (id: string) => void; onOpenNp: () => void; bar: PhoneBarCtx };
export type PhoneSlots = {
  /** Root class (scopes the board-only CSS), e.g. `ph ph-menu`. */
  className: string;
  /** Replaces the bar's row on phones. */
  bar?: (c: PhoneBarCtx) => ReactNode;
  /** After the search line's keys (the board hides "+ Filter" / "All filters" on phones when it replaces them). */
  searchAfter?: (c: PhoneCardCtx) => ReactNode;
  /** Replaces the bottom tabs on phones. */
  tabs?: (c: PhoneTabsCtx) => ReactNode;
};
