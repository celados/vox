---
type: Guide
title: vox usage
description: Per-task rules for notifying, transcribing, exporting, speaker identity, vocabularies and speech synthesis.
---

# vox

Read the section for your task, then the inputs it names: `vox hear --help`, or several at once with `vox @doc.peek 'commands.md::{hear,export}'`.

## Everywhere

- Provider keys need no setup and are not command arguments. vox resolves them from the environment (`DASHSCOPE_API_KEY`, `MIMO_API_KEY`, `FISH_API_KEY`), then the vault (latch). A key nobody can find is for a person to fix — `vox status` shows what was tried; don't hunt for it.
- A failure is one YAML document with `$vox.error.code` (UPPER_SNAKE), `message`, and often a `hint` naming the next command. A malformed call (unknown command or flag, input the schema rejects, `INVALID_USAGE`: mutually exclusive flags, an unknown id, an unsupported capability) prints it on stdout with exit 64, before any side effect; every other failure prints it on stderr with exit 1. `ENV_UNAVAILABLE` (no ffmpeg, no TTY) is exit 1. Branch on `code`, never on prose. `SESSION_NOT_FOUND` → `vox session.list`; `KEY_UNAVAILABLE` → `vox status`.
- A success may open with a `$vox` header (`notices`, `warnings`). Then the result is under `output:`; with no header it is the document's top level. Read `output` first.
- Stored runs, `export`, `session.*`, `speaker.*` and cached `say` read no key. `VOX_HOME` relocates `~/.vox` for isolated tests.
- Models, defaults, voices, scenes and custom STT/TTS protocols are overridden in `~/.vox/vox.config.ts` (or `$VOX_CONFIG`) without upgrading the binary. Active profiles appear in `vox status`; the typed contract is [config.d.ts](./config.d.ts) (`vox @doc.toc config.d.ts`).

## Notifying — notify.*

- Use `vox notify.trigger` whenever the user must hear about something or act: a task finished, a preview is ready, a confirmation, login or 2FA is needed, a build failed.
- `vox notify.list` shows the scenes available here: built-ins `info`, `success`, `warn`, `urgent`, plus `~/.vox/vox.config.ts` and the project's `.agents/vox.config.ts` / `vox.config.ts`.
- `notify.trigger` speaks the message, opens a non-focus-stealing macOS card, and blocks until the user presses an action, the card closes `linger` seconds after the last playback, or a newer notification replaces it. Pass `--detach` for fire-and-forget.
- Branch on `action` (the pressed action id, `open-thread` when the user jumped back to a T3 thread, `timeout`, or `replaced`); `summary` is a one-line description. Scene config and `onPress` hooks: [notify.md](./notify.md).

## Transcribing — hear, session.*

- Pass `--lang` for known-language audio: the cheapest quality win. Pass the whole file; splitting to get under a limit truncates words at every cut. Expect about a minute per 45 minutes of audio.
- `fun` (default) and `qwen` cap at 12 hours / 2 GB. `mimo` takes only MP3/WAV up to 10 MB and returns plain text with no timestamps, speaker labels or vocabularies; use it for short A/B samples.
- `hear` writes `~/.vox/runs/<sid>/transcript.md` and returns the run record. A long transcript folds to `output.preview`, and a `$vox.notices` entry names the `export` command to read it in full; run that rather than re-reading the record. `session.list` is the same records without text.
- The run id hashes audio plus arguments, so repeating a call is a cache hit; `refresh: true` re-recognizes.

## Exporting — export

`export` renders a stored run. Without `--output`, stdout is the document itself, not YAML. Use `srt`/`vtt`/`txt`/`json` for subtitles and plain text; the `hear` record is not a subtitle file. Exports use the latest saved speaker-identity snapshot.

## Speaker identity — speaker.*, hear --identify

Local, Apple Silicon, needs `uv` and `ffmpeg`. Voiceprints are personal voice data: treat them accordingly. Enrollment rules, matching semantics and storage: [speaker.md](./speaker.md).

## Vocabularies — vocab.*, hear --vocab

A vocabulary is a YAML file you write at `~/.vox/vocabulary/<name>.yaml`; there is no create or edit command. `hear --vocab <name>` syncs on demand, and editing the file changes the run id. It only biases domain terms; it cannot rescue bad audio. File format and quota: [vocab.md](./vocab.md).

## Speaking — say, voice.*

- `vox say` is for one-shot playback or writing a WAV (`--output`, which does not play). To alert or prompt the user, use `notify.trigger`.
- Multi-line text goes on stdin via `vox say --text - <<'EOF'` (no YAML indentation needed), or as `text: { ref: 'file:<path>' }` when a script is already on disk — don't paste it back.
- Voices: Qwen-Audio-3.1-TTS (default `longanhuan_v3.1`, plus system voices `longanlingxin_v3.1`, `xunanchuan_v3.1`, `longanfengyue_v3.1`; any other `*_v3.1` id runs on the flash model; catalog: <https://help.aliyun.com/zh/model-studio/qwen-audio-tts-voice-list>) and Fish Audio `s2.1-pro-free` (any 32-char hex community or cloned voice id, e.g. `b85cea56ae294ec19dfbc46ceb2199dd`). `instruct` works on Qwen voices only (Fish ignores it). `voice.list` returns `output.system` and `output.cloned`; without a DashScope key, `$vox.warnings` says cloned voices are not listed. Omitting `voice` reuses the last one.
- Cloned voices are plus-model ids `qwen-audio-3.1-tts-plus-<name>-<hash>`; `voice.record --name` takes 1–10 letters or digits, and the returned `voiceId` goes straight to `say --voice`.
- `voice.*` is TTS voice cloning; `speaker.*` is recognition identity. They are unrelated.

## Feedback

File issues at [celados/vox](https://github.com/celados/vox/issues) with the command, the run id and the YAML error document.
