import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { installView } from '@/app/install';
import { aboutPage, lostPart, pipeOpen } from '@/app/installWorker';

const pub = (f: string) => new URL(`../../public/${f}`, import.meta.url);
const PC = { installed: false, offered: false, ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32', touch: 10 };

describe('Install app', () => {
  it('shows a key only when the browser offers it, a line on iPhone and iPad, nothing when installed', () => {
    expect(installView(PC)).toBeNull();
    expect(installView({ ...PC, offered: true })).toBe('key');
    expect(installView({ ...PC, offered: true, installed: true })).toBeNull();
    const phone = { ...PC, ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', platform: 'iPhone' };
    expect(installView(phone)).toBe('iphone');
    expect(installView({ ...phone, installed: true })).toBeNull();
    const mac = { ...PC, ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel' };
    expect(installView({ ...mac, touch: 5 })).toBe('iphone');
    expect(installView({ ...mac, touch: 0 })).toBeNull();
  });

  it('the manifest has what an install needs, and the page names it', () => {
    const m = JSON.parse(readFileSync(pub('app.webmanifest'), 'utf8')) as { id: string; start_url: string; scope: string; display: string; icons: { src: string; sizes: string; purpose?: string }[] };
    expect([m.id, m.start_url, m.scope, m.display]).toEqual(['/clearsky-music-jukebox/', './', './', 'standalone']);
    for (const i of m.icons) {
      const png = readFileSync(pub(i.src));
      expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(i.sizes);
    }
    expect(m.icons.some((i) => i.purpose === 'maskable')).toBe(true);
    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
    for (const [, href] of html.matchAll(/rel="(?:manifest|apple-touch-icon)" href="\.\/([^"]+)"/g)) expect(existsSync(pub(href))).toBe(true);
    expect(html).toMatch(/rel="manifest"[\s\S]*rel="apple-touch-icon"/);
  });
});

describe('what a page tells the worker', () => {
  it('its start file, and busy while session songs run', () => {
    const at = () => aboutPage('https://music.example/clearsky-music-jukebox/assets/index-entry001.js', '/clearsky-music-jukebox/');
    expect(at()).toEqual({ entry: 'assets/index-entry001.js', busy: false });
    const [a, b] = [pipeOpen(), pipeOpen()];
    a();
    a(); // (twice is once)
    expect(at().busy).toBe(true);
    b();
    expect(at().busy).toBe(false);
  });
  it('a part that cannot load: says why', () => {
    expect(lostPart(false)).toMatchObject({ reload: false });
    expect(lostPart(true)).toMatchObject({ reload: true });
  });
});
