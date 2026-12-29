import { openRecap } from './open';

/** The way in from the Playlists page. Around New Year last year's cards matter too: the show has a key for each year. */
export function YearCard() {
  return (
    <button type="button" className="pl-year" onClick={(e) => void openRecap(e.currentTarget)}>
      <b>{new Date().getFullYear()}</b>
      <span><strong>Your year in music</strong><small>Minutes, top songs, streaks and more, counted on this device</small></span>
    </button>
  );
}
