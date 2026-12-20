import type { Track } from '@/library/model';
import { useTrack } from '@/player/player';
import { SESSION_FOLDER } from '@/player/sessionTrack';

/**
 * The small, always-loaded part of "Download with effects" (M14 item 1): the opener and the Sound card's button. The
 * dialog, the renderer and the encoders load only when the dialog opens (download chunk).
 */
export function openDownload(t: Track, near?: Element | null): void {
  void import('./DownloadDialog').then((m) => m.mountDownload(t, near ?? null));
}

/** Sound card header: download the song that is playing, with the settings on this card. */
export function DownloadSoundButton() {
  const t = useTrack();
  if (!t || t.folderId === SESSION_FOLDER) return null; // (a session song's file is another device's: its menu has Keep a copy)
  return (
    <button type="button" className="px-ibtn" aria-label={`Download “${t.title}” with these effects`} title="Download with effects" onClick={(e) => openDownload(t, e.currentTarget)}>
      <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M12 4v11M7 10.5l5 5 5-5M5 19.5h14" />
      </svg>
    </button>
  );
}
