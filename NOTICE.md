# Notice

VocalFlow Studio source code is licensed under `AGPL-3.0-or-later` unless a file
states otherwise.

The names `VocalFlow` and `VocalFlow Studio`, along with any project logos,
icons, product marks, and release artwork, are brand assets. They are not
licensed for use as product branding in modified or redistributed versions
without separate permission.

Commercial licensing is available separately for proprietary distribution,
white-label builds, and enterprise use.

## Third-party code in this repository

- `apps/desktop/src/renderer/vendor/signalsmith-stretch.mjs`: [Signalsmith Stretch](https://github.com/Signalsmith-Audio/signalsmith-stretch) (commit `a670068d`), Geraint Luff / Signalsmith Audio Ltd., MIT; licence text in `signalsmith-stretch.LICENSE.txt` beside it. The file is the copy from [Trinkle23897/karaoke](https://github.com/Trinkle23897/karaoke) (MIT, Jiayi Weng and contributors), which changed the upstream release in four places: inactive processing returns silence before the DSP runs, the processor reconfigures when the channel count changes, the branch that made unreachable is removed, and the embedded WASM factory is exposed as `createModule`.

- `apps/desktop/src/shared/hanSimplify.ts`: a Traditional-to-Simplified character table generated from the single-character entries of `zh2Hans` in [zhconv](https://github.com/gumblex/zhconv) 1.4.3, whose conversion data comes from MediaWiki and is GPL-2.0-or-later.

## Outside services the apps ask

- Song lists by artist come from Apple's public iTunes Search API (`itunes.apple.com`, no account or key). The text typed into the search box is sent there to see whether it is an artist's name. Only names and song titles are read; no audio, artwork or preview comes from it.
- Lyrics may come from LRCLIB (`lrclib.net`, a community catalogue of synced lyrics, no account or key). After a song's words were recognised from its audio, the song's name and artist, read from the video's title, are sent there; an entry's lyrics are used only when they fit the recording. This can be switched off in Settings. The lyrics belong to their authors and publishers and are kept only in the song's folder on the user's computer.

## Models fetched on request

Settings → Lyrics recognition can download a model from Hugging Face (`huggingface.co`, or the mirror set under Advanced) into the app's own cache, only when the user picks it:

- `Systran/faster-whisper-medium`: OpenAI's Whisper medium (MIT) converted for faster-whisper.
- `mlx-community/Qwen3-ASR-1.7B-8bit`: Qwen3-ASR 1.7B by the Qwen team (Apache-2.0), converted to 8-bit MLX weights. On Apple silicon only; it runs with MLX and mlx-audio (both MIT) and transformers (Apache-2.0), which the macOS Apple-silicon installers carry in their Python runtime.

## Models shipped in the installers

The installers carry model files next to the app; they are not part of the source tree.

- `bs_roformer_karaoke_anvuew.ckpt` with `config_bs_roformer_karaoke_anvuew.yaml`: the karaoke BS-Roformer by [anvuew](https://huggingface.co/anvuew/karaoke_bs_roformer), whose model card states GPL-3.0. Used unchanged for the optional "keep backing vocals" separation; fetched from the [python-audio-separator](https://github.com/nomadkaraoke/python-audio-separator) release and checked against a pinned SHA-256 in `apps/desktop/scripts/fetch-bundled-models.sh`.
