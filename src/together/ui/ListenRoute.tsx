import { Navigate, useParams } from 'react-router';
import { PENDING_KEY } from '../keys';

/** An invite link `#/listen/<code>`: keeps the code and opens the real app (M10 WP4, picked m10r1-c), where the
 *  Together engine picks the code up and opens the seal's popover on Join with the code filled in. It never joins by
 *  itself. Imports nothing heavy: the session code loads with the app's lazy Together pieces. */
export function ListenRoute() {
  const { code } = useParams();
  try {
    if (code) sessionStorage.setItem(PENDING_KEY, decodeURIComponent(code));
  } catch {
    // no storage (or a broken %-escape): the app opens without the code
  }
  return <Navigate to="/" replace />;
}
