import { install, useInstallView } from './install';

/** Settings: put the app on the home screen. Nothing at all when it is installed, or the browser cannot. */
export function InstallKey() {
  const view = useInstallView();
  if (!view) return null;
  return (
    <section>
      <h3 className="px-cap">Install app</h3>
      <p className="mb-2 text-xs leading-snug text-lilac">
        {view === 'key' ? 'Opens from your home screen in its own window, also without internet.' : 'On iPhone and iPad: tap Share, then Add to Home Screen.'}
      </p>
      {view === 'key' && (
        <button type="button" className="px-pill" onClick={() => void install()}>
          Install app
        </button>
      )}
    </section>
  );
}
