import type { ComponentType } from 'react';
import { ProtoA } from './ProtoA';
import { ProtoA2 } from './ProtoA2';
import { ProtoA3 } from './ProtoA3';
import { ProtoD } from './ProtoD';
import { ProtoE } from './ProtoE';
import { ProtoF } from './ProtoF';
import { ProtoG } from './ProtoG';

/**
 * M3 R3 app-shell prototypes. Ids are FROZEN once shown to Deepak (picks live in localStorage by id).
 * The council (2026-12-10, .claude/review/m3r3-council/) dropped B · Gallery Rail and C · Three Panes; their files
 * (ProtoB.tsx, ProtoC.tsx) stay for reference and can come back by adding them here.
 */
export type Proto = { id: string; name: string; idea: string; render: ComponentType };
export const PROTOS: Proto[] = [
  { id: 'm3r3-a', name: 'A · Deck Tabs', idea: 'Paper title card with the search inside; red-swash tabs (bottom on phone); artists dealt as cards', render: ProtoA },
  { id: 'm3r3-d', name: 'D · Stage Home', idea: 'The 3D stage is home; the library is a sheet you pull up over it', render: ProtoD },
  { id: 'm3r3-e', name: 'E · Command Bar', idea: 'One bar (Ctrl K) finds songs, artists and actions; title card over all songs; queue as a fan', render: ProtoE },
  { id: 'm3r3-f', name: 'F · Artist Index', idea: 'A-Z artist column with a letter rail; each artist a paper title card over their songs', render: ProtoF },
  { id: 'm3r3-g', name: 'G · Gallery Wall + Dock', idea: 'Every song as a gold-framed cover under a title card; a floating dock opens rising cards', render: ProtoG },
];

/**
 * M3 R3b (Deepak's R3 notes, 2026-12-10): A refined, and the A x E hybrid; each bar look shown once.
 * Any bar look fits either shell (one prop). Ids FROZEN once shown.
 */
export const PROTOS_R3B: Proto[] = [
  { id: 'm3r3b-a', name: 'A2 · Deck Tabs · Aura bar', idea: 'A refined: full-width list, queue fan in the bar; the cover colour glows out of the bar', render: () => <ProtoA2 look="aura" /> },
  { id: 'm3r3b-b', name: 'A2 · Deck Tabs · Frost bar', idea: 'A refined; the bar is the playing cover, blurred and darkened', render: () => <ProtoA2 look="frost" /> },
  { id: 'm3r3b-c', name: 'A×E · Title card + artist bar · Ribbon bar', idea: "E's numeral title card with A's search inside, artist chips over the songs; a cover-coloured progress ribbon", render: () => <ProtoA2 hybrid look="ribbon" /> },
  { id: 'm3r3b-d', name: 'A×E · Title card + artist bar · Aura bar', idea: 'The hybrid with the glowing aura bar', render: () => <ProtoA2 hybrid look="aura" /> },
];

/**
 * M3 R3s (Deepak 2026-12-11 on R3b: "sound effects panel looks a bit too generic, experiment. Also it needs to have a
 * pitch control too", then "try 5 variations"): five Sound panel designs on the picked shell (A x E, glow bar), each opening with the Sound
 * card up. Same settings and audio chain underneath; only the panel differs. Ids FROZEN once shown.
 */
/** R3d: Deepak's R3c picks b (tokens) + d (sentence) merged; two ways to open a phrase's options. */
export const PROTOS_R3D: Proto[] = [
  { id: 'm3r3d-a', name: 'Paper menus', idea: '+ Filter unfolds the sentence under the search; each phrase opens a paper menu right under it, in the card’s look', render: () => <ProtoA3 mode="tokens" sentence="paper" /> },
  { id: 'm3r3d-b', name: 'Shelf in the card', idea: '+ Filter unfolds the sentence; a phrase opens its options as a shelf inside the card, no floating menu', render: () => <ProtoA3 mode="tokens" sentence="shelf" /> },
];

/** R3v: Deepak's R3s notes merged (Console head, Playground presets, Night Sky EQ + effects, straight-slider ease). */
export const PROTOS_R3V: Proto[] = [
  { id: 'm3r3v-a', name: 'Halo + Padlock', idea: 'Hover a star: a tick ring rises and the star turns to point at its value. Effects as orbits; rows drag too. A padlock between pitch and speed', render: () => <ProtoA2 hybrid look="glow" soundVariant="blendA" startSound /> },
  { id: 'm3r3v-b', name: 'Knob cap + Tidal lock', idea: 'Hover a star: it sinks into a Console knob cap. Orbits + draggable rows. Keep-pitch is a tidally locked moon', render: () => <ProtoA2 hybrid look="glow" soundVariant="blendB" startSound /> },
  { id: 'm3r3v-c', name: 'Lens + Bolt, straight tracks', idea: 'Hover a star: a glass lens shows the dB and the star rides its rim. Filters and effects as straight star tracks. A vault bolt locks pitch', render: () => <ProtoA2 hybrid look="glow" soundVariant="blendC" startSound /> },
];

/** R3w: Deepak's R3v picks (a, with c's effects) refined. */
export const PROTOS_R3W: Proto[] = [
  { id: 'm3r3w-a', name: 'Captioned presets, roomy effects', idea: 'Preset pictures carry their EQ line, and a caption says what the active one does; effects as straight tracks with ↺ resets', render: () => <ProtoA2 hybrid look="glow" soundVariant="blendW1" startSound square /> },
  { id: 'm3r3w-b', name: 'Record sleeves, compact effects', idea: 'Presets as record sleeves; the chosen one slides its record out. Effects in two compact columns', render: () => <ProtoA2 hybrid look="glow" soundVariant="blendW2" startSound square /> },
  { id: 'm3r3w-c', name: 'Preset list, one-line effects', idea: 'Presets as a list that says what each does; each effect on one tight line', render: () => <ProtoA2 hybrid look="glow" soundVariant="blendW3" startSound square /> },
];

/** R3x: Deepak's R3w notes (a's effects + lock; b's presets without the record, bigger, one-line names). */
export const PROTOS_R3X: Proto[] = [
  { id: 'm3r3x-a', name: 'Squares, two rows', idea: 'Eight bigger square presets per row, one-line names; a’s effects with ↺ and the padlock', render: () => <ProtoA2 hybrid look="glow" soundVariant="blendX1" startSound square /> },
  { id: 'm3r3x-b', name: 'Wider squares + caption', idea: 'Five wider presets per row and a line saying what the chosen one does; same effects and padlock', render: () => <ProtoA2 hybrid look="glow" soundVariant="blendX2" startSound square /> },
  { id: 'm3r3x-final', name: 'Final (your pick)', idea: 'a’s two rows of squares + the caption line; “Slow+reverb” fits on one line', render: () => <ProtoA2 hybrid look="glow" soundVariant="final" startSound square /> },
];

export const PROTOS_R3S: Proto[] = [
  { id: 'm3r3s-a', name: 'Console', idea: 'A hardware mixing desk: gold knobs you turn, faders with a live spectrum behind them', render: () => <ProtoA2 hybrid look="glow" soundVariant="console" startSound /> },
  { id: 'm3r3s-b', name: 'Playground', idea: 'Drag one puck on an XY pad for tone and space; draw the EQ curve directly; big scene tiles', render: () => <ProtoA2 hybrid look="glow" soundVariant="pad" startSound /> },
  { id: 'm3r3s-c', name: 'Night Sky', idea: 'The EQ is a constellation you drag; the filters are horizons; effects orbit as rings', render: () => <ProtoA2 hybrid look="glow" soundVariant="sky" startSound /> },
  { id: 'm3r3s-d', name: 'Tape Deck', idea: 'A retro hi-fi strip: reels turn with speed and pitch, VU needles, piano-key presets', render: () => <ProtoA2 hybrid look="glow" soundVariant="tape" startSound /> },
  { id: 'm3r3s-e', name: 'Effect Cards', idea: 'A pedalboard: each effect a stompbox you switch on and tweak; "surprise me" picks a tasteful combo', render: () => <ProtoA2 hybrid look="glow" soundVariant="cards" startSound /> },
  { id: 'm3r3s-z', name: 'Classic (R3b, with pitch)', idea: 'The R3b panel for comparison, now with the pitch slider', render: () => <ProtoA2 hybrid look="glow" soundVariant="classic" startSound /> },
];

/**
 * M3 R3c (Deepak's R3b notes on c, 2026-12-11): the picked A x E shell with the glow bar; the artist bar is a
 * wheel/drag-scrolling multi-select; a filter system (length, artists, playlists, vibe, genre) and search that
 * suggests filters, done five ways ("Prototype multiple ways to do it", "try 5 variations"). Ids FROZEN once shown.
 */
export const PROTOS_R3C: Proto[] = [
  { id: 'm3r3c-a', name: 'Filter rail', idea: 'Menus for length, vibe, playlist under the artist bar; suggestions drop down under the search', render: () => <ProtoA3 mode="rail" /> },
  { id: 'm3r3c-b', name: 'Tokens in search', idea: 'Filters live in the search box as tokens; Tab accepts the grey suggestion; + Filter menu', render: () => <ProtoA3 mode="tokens" /> },
  { id: 'm3r3c-c', name: 'Filter sheet', idea: 'One Filters button opens every filter (length bars, vibe tiles); a suggestion card tops the list', render: () => <ProtoA3 mode="sheet" /> },
  { id: 'm3r3c-d', name: 'Sentence', idea: 'The title card reads as a sentence you edit: “Chill songs by Rihanna, under 3 min, from Liked”', render: () => <ProtoA3 mode="sentence" /> },
  { id: 'm3r3c-e', name: 'Command palette', idea: 'Ctrl K (or click search): one list mixes filters, songs and artists; quick filter chips', render: () => <ProtoA3 mode="palette" /> },
];
