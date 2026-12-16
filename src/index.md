---
type: Guide
title: vox usage
description: Agent-facing contract for transcription, speaker identity, and speech synthesis.
---

# vox

File transcription, interactive macOS voice notifications, and TTS through Alibaba Model Studio, with local MLX speaker identification. **Use `vox notify.trigger` whenever alerting, reminding, or asking the user to act**; use `vox say` only for one-shot speech playback or exporting a WAV file. `vox hear` uploads a file, transcribes it, and stores a **run**; markdown, subtitles and plain text are exports of that run. No realtime ASR, no microphone transcription. Preflight: `vox status`.

Read the section for your task, then only that slice: `vox @schema hear`, or several at once with `vox @schema '{hear,export}'`. Deeper material: `vox @skill references/<file>`.

## Everywhere

- Provider keys need no setup and are not command arguments. vox resolves them automatically from the environment (`DASHSCOPE_API_KEY`, `MIMO_API_KEY`, `FISH_API_KEY`), then the vault (latch). A key nobody can find is for a person to fix — check with `vox status`; don't hunt for it.
- Failures exit 1 with `error: DOMAIN_ERROR` and a `code`. Branch on `code`, never on the exit status or detail prose. `session_not_found` → `vox session.list`.
- Stored runs, `export`, `session.*`, `speaker.*` and cached `say` read no key. `VOX_HOME` relocates `~/.vox` for isolated tests.
- Models, defaults, voices, and custom STT/TTS protocols can be overridden in `~/.vox/vox.config.ts` (or `$VOX_CONFIG`) without upgrading the binary. Active profiles appear in `vox status`; full TypeScript config contract: `vox @skill references/config.d.ts`.

## Transcribing — `'{hear,session.*}'`

- Pass `--lang` for known-language audio: the cheapest quality win. Pass the whole file; splitting to get under a limit truncates words at every cut. Expect about a minute per 45 minutes of audio.
- `fun` (default) and `qwen` cap at 12 hours / 2 GB. `mimo` takes only MP3/WAV up to 10 MB and returns plain text with no timestamps, speaker labels or vocabularies. Use it for short A/B samples.
- `hear` writes `~/.vox/runs/<sid>/transcript.md` and returns a YAML envelope. A long transcript folds to `preview` plus a `$hints` export command; run that rather than re-reading the envelope. `session.list` is the same records without text.
- The run id hashes audio plus arguments, so repeating a call is a cache hit; `refresh: true` re-recognizes.

## Exporting — `export`

`export` renders a stored run. Without `--output` stdout is the document itself, not a YAML wrapper. Use `srt`/`vtt`/`txt`/`json` for subtitles and plain text; the envelope is not a subtitle file. Exports use the latest saved speaker-identity snapshot.

## Speaker identity — `'speaker.*'` (and `hear --identify`)

Local, Apple Silicon, needs `uv` and `ffmpeg`. Voiceprints are personal voice data: treat them accordingly. Enrollment rules, matching semantics and storage: `vox @skill references/speaker.md`.

## Vocabularies — `'vocab.*'`

A vocabulary is a YAML file you write at `~/.vox/vocabulary/<name>.yaml`; there is no create or edit command. `hear --vocab <name>` syncs on demand, and editing the file changes the run id. It only biases domain terms; it cannot rescue bad audio. File format and quota: `vox @skill references/vocab.md`.

## Notifying — `'notify.*'` (preferred for user alerts)

- **Always prefer `vox notify.trigger` over `vox say` when notifying the user** (task finished, preview ready, need confirmation/login/2FA, build failed).
- Call `vox notify.list` first to see scenes available in the current project (built-ins `info`, `success`, `warn`, `urgent` plus `~/.vox/vox.config.ts` and project `.agents/vox.config.ts` / `vox.config.ts`).
- `vox notify.trigger` speaks the message, opens a non-focus-stealing macOS floating card, and blocks until the user presses an action, the card auto-dismisses after `linger` seconds, or a newer notification replaces it. Pass `--detach` for fire-and-forget.
- Branch on stdout `action` (the pressed action id, `timeout`, or `replaced`); `summary` gives a one-line human/agent description. Scene config and `actions` hooks: `vox @skill references/notify.md`.

## Speaking — `'{say,voice.*}'`

- Use `vox say` only for one-shot TTS playback or writing a WAV file (`--output`). For alerting or prompting the user, use `vox notify.trigger`.
- Multi-line text goes on stdin via `vox say --text - <<'EOF'` (no YAML indentation needed), or as `text: { ref: 'file:<path>' }` when a script is already on disk — don't paste it back.
- Models: Qwen-Audio-3.1-TTS (default voice `longanhuan_v3.1`, plus system voices `longanlingxin_v3.1`, `xunanchuan_v3.1`, `longanhuan_v3.1`, `longanfengyue_v3.1`; any other `*_v3.1` id runs on flash) and Fish Audio `s3-pro` (any 32-char hex community/cloned voice id, e.g. `b85cea56ae294ec19dfbc46ceb2199dd`). `instruct` works on Qwen voices; `--output` writes a WAV and does not play.
- Cloned voices are plus-model ids `qwen-audio-3.1-tts-plus-<name>-<hash>`; `voice.record --name` takes 1-10 letters or digits.
- `voice.*` is TTS voice cloning; `speaker.*` is recognition identity. They are unrelated.

## Feedback

File issues at [celados/vox](https://github.com/celados/vox/issues) with the command, the run id and the YAML error document.
