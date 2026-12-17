---
type: Guide
title: vox
description: File transcription, local MLX speaker identity, and TTS through an agent-facing CLI.
---

# vox

Agent-facing speech to text and text to speech, over Alibaba Model Studio
(DashScope). An [argc](https://github.com/ethan-huo/argc) CLI on Bun.

Offline file transcription: upload, infer, store. There is no realtime ASR
and no microphone capture for transcription — vox transcribes files, up to
12 hours each.

Transcription is content-addressed: the same audio and the same recognition
options always resolve to the same run id, and everything after transcription
— markdown, subtitles, plain text — is an operation on the stored run. The
full surface contract lives in [docs/cli-schema.md](docs/cli-schema.md).

## Named meeting transcripts

```bash
vox speaker.enroll "{ id: 'ethan', name: 'Ethan', file: 'ethan.wav' }"
vox speaker.enroll "{ id: 'deniffer', name: 'Deniffer', file: 'deniffer.wav' }"
vox hear "{ file: 'meeting.m4a', identify: true, output: 'meeting.transcript.md' }"
```

Enrollment uses 3–30 seconds of clean solo speech. Model weights and the isolated
Python helper download on first use into `~/.vox`; matching runs on local MLX,
while Alibaba handles transcription and anonymous speaker separation. Uncertain
identities stay anonymous. `speaker.identify` reprocesses a stored run after
profile changes without repeating ASR. See `vox @doc.peek speaker.md` and
`vox @doc.peek commands.md::speaker` for the complete contract.

## Install

From a checkout:

```bash
bun install
bun run build     # → dist/vox (compiles src/docs and commands.md)
dist/vox --help
dist/vox @doc.list
```

From a GitHub Release:

```bash
curl -fsSL https://raw.githubusercontent.com/celados/vox/main/install.sh | bash
```

`uv` and `ffmpeg` are required for local speaker identity on Apple Silicon.
For ordinary ASR/TTS, `ffmpeg`/`ffprobe` are optional: `ffprobe` reports duration for non-WAV input
before upload, `ffmpeg` compresses the TTS cache and records a clone sample.
Playback uses `afplay` on macOS, or `ffplay`/`aplay`.

## Quick Start

```bash
vox status                     # which provider keys resolve (env, then latch)

vox hear --file meeting.wav    # → YAML envelope with the run id
vox export --sid a3f1c2 --format srt

vox say --text 'Hello world' --voice longanhuan_v3.1
```

## Speech to text

```bash
vox hear --file recording.wav
vox hear --file lecture.mp3 --lang zh
vox hear "{ file: 'lecture.mp3', lang: ['zh'] }"
vox hear "{ file: 'meeting.m4a', speakers: true }"
vox hear "{ file: 'recording.wav', vocab: 'meeting' }"
vox hear "{ file: 'recording.wav', refresh: true }"

vox session.list
vox session.list --file recording.wav
vox session.remove --sid a3f1c2

vox export --sid a3f1c2 --format md
vox export --sid a3f1c2 --format srt --output out.srt
vox export --sid a3f1c2 --format json
```

`hear` prints one YAML document. A short transcript is inlined as `text`; a
long one folds to a `preview`, and a `$vox.notices` entry names the
`vox export` command. Whenever a `$vox` header (`notices`, `warnings`) is
present, the command's result sits under `output:`; with no header it is the
document's top level.

Failures print one YAML document whose `$vox.error.code` is a closed-set
UPPER_SNAKE code (`SESSION_NOT_FOUND`, `KEY_UNAVAILABLE`, …). A malformed call
prints it on stdout with exit 64 (this includes `INVALID_USAGE`: mutually
exclusive flags, an unknown id); every other failure on stderr with exit 1.

### How it runs

Every transcription is a file job: the audio is uploaded to Model Studio's
free 48-hour temporary store, an async task is submitted, and vox polls it
to completion — roughly a minute per 45 minutes of audio.

| `model`         | Model                                | Hotword lists | Super hotwords  | Diarization |
| --------------- | ------------------------------------ | ------------- | --------------- | ----------- |
| `fun` (default) | `fun-asr`                            | yes           | no              | yes         |
| `qwen`          | `qwen-audio-3.1-asr-flash-filetrans` | yes           | yes (weight 50) | yes         |

Both cap at 12 hours / 2GB.

## Vocabularies

A vocabulary is a YAML file. The CLI never edits it — it only reconciles it
with the server-side hotword list.

```yaml
# ~/.vox/vocabulary/meeting.yaml
lang: zh
default_weight: 4
words:
  百炼: 5
  Fun-ASR: 5
  赛德克巴莱:
```

```bash
vox vocab.list
vox vocab.sync --name meeting
vox vocab.prune --dryRun
```

The account cap is 10 lists shared across all models.

## Text to speech

```bash
vox say --text '你好世界' --voice xunanchuan_v3.1 --speed 1.2
vox say --text 'Save this' --output out.wav
vox say --voice longanhuan_v3.1 --text - <<'EOF'
First line.
Slow and clear.
EOF
vox say "{ text: { ref: 'file:script.txt' } }"   # read the text from a file
vox voice.list
vox voice.record --file sample.wav --name myvoice
vox cache.status
```

Model: Qwen-Audio-3.1-TTS. System voices on the plus model:

| Voice              | Gender | Language |
| ------------------ | ------ | -------- |
| longanlingxin_v3.1 | Female | zh/en    |
| xunanchuan_v3.1    | Male   | zh/en    |
| longanhuan_v3.1    | Female | zh/en    |
| longanfengyue_v3.1 | Female | zh/en    |

Any other `*_v3.1` voice (for example `loongbella_v3.1`) runs on the flash model; see
the [voice list](https://help.aliyun.com/zh/model-studio/qwen-audio-tts-voice-list).
Cloned voices (`voice.record`) use the plus model. `--instruct` takes a free-text delivery style on Qwen voices only. Fish Audio voices
(`s2.1-pro-free`, any 32-char hex community or cloned id) ignore it.

## Configuration (`vox.config.ts`)

Protocols (`dashscope-filetrans`, `mimo-audio-chat`, `dashscope-tts-ws`) are
built in; models, defaults, capabilities, voices, and custom handlers can be
overridden in `~/.vox/vox.config.ts` (or `$VOX_CONFIG`) without upgrading the
binary. Run `vox @doc.toc config.d.ts` for the TypeScript contract and
`vox status` to inspect the active catalog.

## Storage

```
~/.vox/
  runs/<sid>/          meta.yaml · audio.<ext> · run.json
  vocabulary/          <name>.yaml + .index.json
```

The TTS audio cache lives outside `~/.vox`: `~/Library/Caches/vox` on macOS,
`~/.cache/vox` elsewhere (`VOX_CACHE_DIR` overrides; `VOX_HOME` moves it to
`<VOX_HOME>/cache`).

## Feedback

Issues go to [celados/vox](https://github.com/celados/vox/issues) — include the
command, the run id, and the YAML error document.

## License

MIT
