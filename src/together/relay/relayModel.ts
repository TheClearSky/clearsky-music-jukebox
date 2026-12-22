/** From watch-together (MIT, same author), src/connection/relayModel.ts, unchanged but for this line (2026-12-22). */
/** The relay server's three fields: what is wrong with each, and what a check of it found. Pure. */
import { relayUrls } from '@theclearsky/easy-peer-room';
import type { RelaySetting } from '@theclearsky/easy-peer-room';

type RelayField = keyof RelaySetting;
type Problems = Partial<Record<RelayField, string>>;

const FIELDS: readonly RelayField[] = ['url', 'username', 'credential'];
const EMPTY: RelaySetting = { url: '', username: '', credential: '' };
const EXAMPLE = 'turns:relay.example.com:443';

/** What a browser takes: scheme, host (or an IPv6 address in brackets), port, transport. */
const ADDRESS = /^turns?:(?:\[[0-9a-f:.]+\]|[^\s/@?:[\]]+)(?::(\d{1,5}))?(?:\?transport=(?:udp|tcp))?$/i;

function addressProblem(url: string): string | null {
  const urls = relayUrls(url);
  if (urls.length === 0) return 'Add the relay server’s address.';
  for (const one of urls) {
    if (!/^turns?:/i.test(one)) return `“${one}” is not a relay address: it starts with turn: or turns:, like ${EXAMPLE}`;
    if (one.includes('@')) return 'Leave the username and the password out of the address: they have their own fields.';
    if (/^turns?:\/\//i.test(one)) return `Leave the // out, like ${EXAMPLE}`;
    const port = ADDRESS.exec(one)?.[1];
    if (!ADDRESS.test(one) || (port !== undefined && (Number(port) < 1 || Number(port) > 65535))) return `“${one}” is not a complete address. It looks like ${EXAMPLE}`;
  }
  return null;
}

function relayProblems({ url, username, credential }: RelaySetting): Problems {
  const address = addressProblem(url);
  return {
    ...(address ? { url: address } : {}),
    ...(username ? {} : { username: 'A relay server needs a username.' }),
    ...(credential ? {} : { credential: 'A relay server needs a password.' }),
  };
}

const sameRelay = (a: RelaySetting | null, b: RelaySetting | null) => (a === null || b === null ? a === b : FIELDS.every((field) => a[field] === b[field]));
const isEmpty = (setting: RelaySetting) => FIELDS.every((field) => setting[field].trim() === '');

/** The address as it may be printed: nothing somebody typed before an @. */
const printable = (url: string) =>
  relayUrls(url)
    .map((one) => one.replace(/^(turns?:(?:\/\/)?)[^@]*@/i, '$1'))
    .join(', ');

/** The browser's word about a relay, for somebody who has never seen an error number. */
function checkWords({ ok, detail }: { ok: boolean; detail: string }): { text: string; detail?: string } {
  if (ok) return { text: 'Relay answered', detail: 'It works from this network.' };
  const code = /^The relay refused: .*?\b(\d{3})\b/.exec(detail)?.[1];
  const said = detail.replace(/^The relay refused: /, '');
  if (code === '401') return { text: 'The relay refused the username or the password', detail: said };
  if (code === '701') return { text: 'No answer from the relay', detail: `The address may be wrong, or this network blocks it (${said}).` };
  if (code) return { text: 'The relay refused', detail: said };
  if (detail === 'The relay did not answer.') return { text: 'No answer from the relay', detail: 'The address may be wrong, or this network blocks it.' };
  return { text: 'The check did not work', detail: said };
}

export { addressProblem, checkWords, EMPTY, EXAMPLE, FIELDS, isEmpty, printable, relayProblems, sameRelay };
export type { Problems, RelayField };
