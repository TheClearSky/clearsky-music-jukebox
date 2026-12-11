import { formatDuration } from '@/lib/format';

/**
 * M0 placeholder home: proves the stack, fonts and tokens. M1 replaces the button with folder linking;
 * M3 replaces the whole look through the style picker.
 */
export function Home() {
  return (
    <main className="night-grid flex min-h-full items-center justify-center px-6 py-16">
      <section className="appear w-full max-w-xl rounded-2xl border border-gold-500/30 bg-night-900/80 p-8 text-center shadow-[0_0_60px_rgb(106_79_208/0.18)] sm:p-12">
        <p className="font-kicker text-sm tracking-[0.3em] text-crystal uppercase">Your music, your device</p>
        <h1 className="mt-4 font-title text-3xl font-semibold tracking-wide text-gold-100 sm:text-4xl">ClearSky Music Jukebox</h1>
        <p className="mt-5 text-xl leading-relaxed text-paper/90">
          Play the songs already on your computer or phone. Nothing is uploaded, and every stat stays with you.
        </p>
        <button
          type="button"
          disabled
          className="mt-8 rounded-full border border-gold-500/60 px-6 py-2.5 font-sc text-lg text-gold-200 opacity-60"
          title="Folder linking arrives in milestone M1"
        >
          Link your music folder
        </button>
        <p className="mt-6 font-kicker text-xs tracking-[0.2em] text-lilac uppercase">
          Test library: 863 songs · {formatDuration(52.5 * 3600 * 1000)}
        </p>
      </section>
    </main>
  );
}
