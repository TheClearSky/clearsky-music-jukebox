<h1 align="center">✨ ClearSky Music Jukebox</h1>

<p align="center">
  <strong>Your music, under the night sky.</strong><br />
  A private, local-first player for the songs already on your device. No accounts, no server.
</p>

<p align="center">
  <a href="https://theclearsky.github.io/clearsky-music-jukebox/"><img alt="Open the app" src="https://img.shields.io/badge/open%20the%20app-theclearsky.github.io-d9a93c?style=for-the-badge" /></a>
</p>

<p align="center">
  <a href="https://github.com/TheClearSky/clearsky-music-jukebox/actions/workflows/pages.yml"><img alt="Deploy" src="https://github.com/TheClearSky/clearsky-music-jukebox/actions/workflows/pages.yml/badge.svg" /></a>
  <img alt="local-first" src="https://img.shields.io/badge/local--first-your%20files%20stay%20yours-d9a93c" />
  <img alt="no accounts" src="https://img.shields.io/badge/accounts-none-4b3d7a" />
  <img alt="static site" src="https://img.shields.io/badge/hosting-GitHub%20Pages-797979" />
  <a href="./LICENSE"><img alt="AGPL-3.0-only" src="https://img.shields.io/badge/license-AGPL--3.0--only-797979" /></a>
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
> sentence, the Sound panel and a 3D Now Playing stage.

## Features

|  |  |
|---|---|
| 📁 **Link a folder** | Point it at the folder where your music lives. Files are read where they are, never copied or uploaded. Songs appear while the folder is still being read. |
| 🔎 **Find anything** | Fast, typo-tolerant search across titles, artists (featured ones too), albums and genres, plus filter chips for artist, vibe, length and playlist. |
| 🎶 **A queue that makes sense** | Shuffle only mixes the songs still to come and never brings back what you've heard; turning it off puts them back in list order. Repeat all draws a fresh order every round and never plays the same song twice in a row. Songs you add play in every round. Drag one song or several, or press Play next. The queue says what it is playing from and what happens at the end. |
| 🌌 **A stage for the song** | A 3D Now Playing stage (turntable, orrery, constellation) that moves with the music: kicks, snares, hi-hats and swells each drive their own motion, coloured from the cover art. |
| 🎚️ **Sound** | A ten-band equalizer, presets (Slow+reverb, Big hall, Lo-fi radio…), echo, reverb, speed and pitch with a keep-pitch lock. |
| 🧩 **Advanced Effects** | Wire your own effects: 22 of them (delays, reverbs, crushers, wobbles, pitch), 8 ready-made ones to start from, saved by name. Or describe a sound (“underwater”, “robot in a church”) and it is wired for you, on your device. Heard at once, by everyone in a session, and in downloads. The editor is [react-blender-nodes](https://github.com/TheClearSky/react-blender-nodes). |
| ⚡ **Catchy mode** | Just the best parts: every song starts with the lines that lead up to its catchy part, plays the whole part (or just 8, 16 or 32 bars of it), and blends into the next one: the old song thins out while the new one is already whole, on the beat when their tempos match. Choose the strongest time of that part, or the first time the song gets there. In a session it is one switch for everyone (the host chooses which time), and songs fade instead of blending. |
| 💬 **Ask the jukebox** | Type what you want, in English or Hinglish: play, queue, jump to the chorus, change the sound. Ask “what effects are there?” for every option, or type / for all commands. Works without a model download; switch it on in Settings. |
| 🎆 **Your year** | Your year in music as a set of cards: minutes, top songs and artists, streaks, the hours you listen. Counted on your device. |
| 👥 **Several artists** | Songs with more than one artist list each one, and each name opens its own page. |
| 📻 **Songs like this** | "More like this" and an endless Song radio from any song, from the audio itself: tempo, loudness, brightness and timbre measured on your device. Optionally an AI model that hears mood and instruments, and search by description ("rainy night piano"). |
| 🎧 **Listen together** | Start a session, send the link, and listen at the same moment on several devices, browser to browser. Everyone adds songs from their own device to one shared queue, the remote mix, and you can import the queue you were playing; each song plays with the effects of whoever added it. The host decides who may pause, skip, queue or add songs, or change a song's effects. A small chat lets everyone in the session write to each other. On a slow line, songs come as lighter copies, and as the original again when the line is better (or as you choose under “Sound quality in sessions”). MP3 files can sit a few hundredths of a second apart between two browsers after a jump. |

## Privacy

Everything stays in your browser: the library index, likes, playlists, listening history and settings live in
IndexedDB and local storage on your device. There is no backend to send it to, and nothing leaves your device unless you
turn on or start one of these:

- **Listen together** (only after you press Start or Join): the music the host plays and the songs you share go straight
  to the people you let in, browser to browser and encrypted; names, song titles, covers, the queue and what you write in the chat go with them (the chat is gone when the session ends).
  Public relay servers help the browsers find each other and carry small encrypted messages, never your music. The
  devices of a session also give each other their debug logs (how the connection and the player did, the kind of browser;
  no song names, no full addresses), so “Copy debug log” has everyone's. What you
  received is deleted when the session ends, unless you keep it: a copy in your downloads, or in the app itself when
  you go on with the queue, save it as a playlist or download a song into one (Settings, Music folders, “From
  sessions” deletes those).
  If you turn on a relay server of your own (for networks that block a direct link), the music may pass through that
  server, still encrypted; its address and password are kept in this browser only.
- **Online lyrics** (a switch in Settings): the song's title, artist, album and length go to lrclib.net.
- **Optional models** (below): files are downloaded to your browser; nothing is sent back.

## Optional models

Nothing downloads until you turn a model on in Settings; each switch shows the download size first, the files stay in
your browser (Cache Storage) and work offline after, and turning the switch off offers to delete them. Models only
ever receive data on your device; nothing is sent back.

| Model | Used for | Size | Licence |
|---|---|---|---|
| [LAION CLAP `larger_clap_music_and_speech`](https://huggingface.co/laion/larger_clap_music_and_speech) (ONNX, 8-bit, [Xenova conversion](https://huggingface.co/Xenova/larger_clap_music_and_speech)), audio half | "Listen with an AI model": songs that sound alike | 78 MB + 27 MB engine | Apache-2.0 |
| the same model, text half | "Search by description" | 129 MB | Apache-2.0 |
| [OpenAI Whisper `large-v3-turbo`](https://huggingface.co/openai/whisper-large-v3-turbo) (ONNX, 4-bit, [onnx-community conversion](https://huggingface.co/onnx-community/whisper-large-v3-turbo)) | Writing lyrics for songs that have none (WebGPU, desktop only) | 593 MB | MIT |
| [Qwen3.5 2B](https://huggingface.co/Qwen/Qwen3.5-2B) (ONNX, 4-bit, [onnx-community conversion](https://huggingface.co/onnx-community/Qwen3.5-2B-ONNX-OPT)) | Chat requests the built-in rules don't understand (WebGPU, desktop only) | 1.43 GB | Apache-2.0 |

The CLAP weights are Apache-2.0, but the model was trained on public audio collections (LAION-Audio-630K and music
datasets) whose recordings carry their own, mixed licences; LAION does not guarantee the provenance of every training
clip.

The Whisper and Qwen files are format conversions (to ONNX, with 4-bit weights) of the original models, published by
the onnx-community team on Hugging Face. Those copies do not state a licence of their own; they are treated as carrying
the licence of the model they were converted from (MIT for Whisper, Apache-2.0 for Qwen3.5), which allows
redistributing modified copies. Each file is pinned to a fixed revision. The models run with [transformers.js](https://github.com/huggingface/transformers.js) (Apache-2.0) and ONNX
Runtime Web (MIT), bundled with the app.

The small networks that find the parts of a song (5 MB, used by Catchy mode) come with the app and run on your device.
They are our own; the one that hears the music was taught with the help of
[MusicFM](https://github.com/minzwon/musicfm) (MIT), which is not part of the app.

## Browser support

Linking a folder uses the File System Access API: **Chrome and Edge on desktop** (and Chrome on Android). Other
browsers can open files directly.

## Install it, and use it without internet

On Android, and on a PC in Chrome or Edge, Settings shows an “Install app” key when the browser offers it. On iPhone and iPad:
tap Share, then Add to Home Screen. After one visit the app also opens without internet, Now Playing included: about
1.7 MB in all, most of it fetched quietly a few seconds after the first start. The heavy parts (the engine of the optional models, the
song-parts networks, the effects editor) are kept once you have used them. A new version is picked up the next time you
open the app; it never reloads a page that is open.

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

GNU Affero General Public License v3.0 (`AGPL-3.0-only`). See [`LICENSE`](./LICENSE). Copyright (C) 2026 Deepak Prasad.

If you run a changed copy of this app for other people, offer them its source code too. Your music, playlists and
downloads are yours: the license covers the code, not your files. Versions published before this change stay available
under the MIT license they came with.
