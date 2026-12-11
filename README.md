<h1 align="center">✨ ClearSky Music Jukebox</h1>

<p align="center">
  <strong>Your music, under the night sky.</strong><br />
  A private, local-first player for the songs already on your device. No accounts, no uploads, no server.
</p>

<p align="center">
  <a href="https://theclearsky.github.io/clearsky-music-jukebox/"><img alt="Open the app" src="https://img.shields.io/badge/open%20the%20app-theclearsky.github.io-d9a93c?style=for-the-badge" /></a>
</p>

<p align="center">
  <a href="https://github.com/TheClearSky/clearsky-music-jukebox/actions/workflows/pages.yml"><img alt="Deploy" src="https://github.com/TheClearSky/clearsky-music-jukebox/actions/workflows/pages.yml/badge.svg" /></a>
  <img alt="local-first" src="https://img.shields.io/badge/local--first-your%20files%20stay%20yours-d9a93c" />
  <img alt="no accounts" src="https://img.shields.io/badge/accounts-none-4b3d7a" />
  <img alt="static site" src="https://img.shields.io/badge/hosting-GitHub%20Pages-797979" />
  <a href="./LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-797979" /></a>
</p>

<p align="center">
  <a href="https://theclearsky.github.io/clearsky-music-jukebox/">Open the app</a> ·
  <a href="#features">Features</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="#browser-support">Browsers</a> ·
  <a href="#develop">Develop</a> ·
  <a href="#built-with">Built with</a>
</p>

---

> **Status: early development.** The app now wears its chosen look: the night-sky shell, filters you can read as a
> sentence, the Sound panel and a 3D Now Playing stage. Design rounds still happen in the open: `#/picker` shows them
> live on your own library, and `#/proto/<id>` opens any design full size.

## Features

|  |  |
|---|---|
| 📁 **Link a folder** | Point it at the folder where your music lives. Files are read where they are, never copied or uploaded. |
| 🔎 **Find anything** | Fast, typo-tolerant search across titles, artists (featured ones too), albums and genres, plus filter chips for artist, vibe, length and playlist. |
| 🎶 **A queue that makes sense** | Shuffle only mixes the songs still to come and never brings back what you've heard; turning it off puts them back in list order. Repeat all draws a fresh order every round and never plays the same song twice in a row. The queue says what it is playing from and what happens at the end. |
| 🌌 **A stage for the song** | A 3D Now Playing stage (turntable, orrery, constellation) that moves with the music: kicks, snares, hi-hats and swells each drive their own motion, coloured from the cover art. |
| 🎚️ **Sound** | A ten-band equalizer, presets (Slow+reverb, Big hall, Lo-fi radio…), echo, reverb, speed and pitch with a keep-pitch lock. |
| 👥 **Several artists** | Songs with more than one artist list each one, and each name opens its own page. |

## Privacy

Everything stays in your browser: the library index, likes, playlists, listening history and settings live in
IndexedDB and local storage on your device. Nothing is sent anywhere, and there is no backend to send it to.

## Browser support

Linking a folder uses the File System Access API: **Chrome and Edge on desktop** (and Chrome on Android). Other
browsers can open files directly.

## Develop

```
npm install
npm run dev
npm run type-check
npm run test:unit
npm run build        # type-check + production build + bundle checks
```

Every pull request runs type-check, unit tests and the build; a merge to `main` deploys to GitHub Pages.

## Built with

React, Vite, TypeScript, Tailwind CSS, three.js and the Web Audio API. Bundled third-party licenses are written to
`THIRD_PARTY_LICENSES.txt` at build time.

## License

MIT. See [`LICENSE`](./LICENSE).
