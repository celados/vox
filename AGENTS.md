# vox

An agent-native CLI built with [argc](https://github.com/ethan-huo/argc) on Bun.
Repo: https://github.com/celados/vox

- **Building this tool** — use the `argc` skill. It owns the schema design,
  handler, stdout, and release conventions; don't restate them here.
- **Using this tool** — `vox --help` → `vox @doc.list` → `@doc.toc` /
  `@doc.peek`. Sources: the `summary` in `src/index.ts`, guides and the
  `config.d.ts` contract in `src/docs/`, and `commands.md` projected from
  `src/commands/*.ts`. `skills/vox/SKILL.md` is the harness stub (intent
  matching and immediate `vox --help` routing; its body is only a fallback).
- **Releasing this tool** — use `.agents/skills/release/SKILL.md`; release is a
  `package.json` version bump pushed to `main`, then the workflow tags and
  publishes.
- **Runtime is Bun** — prefer its native APIs and check the source of truth at
  <https://bun.sh/llms.txt> instead of guessing from memory.

## Local binary

Global `vox` on team machines is the release bundle in `~/.local/bin`
(`hq tool.update`, `gh-release`); never `bun link`. Develop with
`bun run build && dist/vox …`: `bun src/main.ts <cmd>` runs every command, but
`--help` and `@doc.*` exist only in the Vite build.

- Do **not** install or commit a `dist/` binary for day-to-day use.
- `dist/` is gitignored. Only CI builds it for GitHub Release assets.

## Storage

On-disk state stays at `~/.vox/` (state, runs, vocabularies, TTS cache). The
TypeScript rewrite reads the same run layout as before: `runs/<sid>/meta.yaml`,
`run.json`, `audio.<ext>`. Run ids are still
`sha256(audio || Go-shaped args JSON)` so existing stored runs remain cache hits.

Playback uses `afplay` (macOS) or `ffplay`/`aplay`. Microphone enrollment uses
`ffmpeg`. `ffprobe` is optional for non-WAV duration checks.

## Testing

`bun test` is offline: store, vocab, export, schema, keyless CLI paths. Provider
keys are resolved on demand in `src/auth.ts` via `io.resolve()` (default chain:
env, then `latch://` via `@celados/argc-latch` using profile `agent`); tests pass env vars
or fake resolvers and never call latch. Live DashScope calls are not mocked —
run `vox hear` / `vox say` by hand against a real key.

`src/dist.test.ts` builds `dist/vox` plus a load-traced bundle
(`VOX_TRACE_BUILD`, `vite.config.ts`) and checks the doc surface, usage errors
(stdout, exit 64) and cold start: `--help` / `@doc.*` evaluate no command
module and `notify.trigger` loads only its own group. Keep every root key in
`src/index.ts` a lazy `() => import('./commands/<key>.ts')`.

## Errors

Domain failures are `VoxError` with an UPPER_SNAKE code (`src/cli-error.ts`),
mapped by `mapVoxError` to `$vox.error`. Hints are developer templates; never
interpolate provider or file content into one.

## Local install after every change

On the user's machines `vox` is the release bundle in `~/.local/bin`,
installed by `hq tool.update`. A change is not done when
it merges or releases. It is done when the user's local `vox` runs it. The
user does not watch for this, so do it without being asked:

1. After the release workflow for your change succeeds, check whether the tool is
   installed: `command -v vox`. If it is not, stop here.
2. Run `hq tool.update "{ tools: ['vox'] }"`. It prints `before -> after`.
3. Check your change with the installed binary, for example `vox --help` or the
   command you changed.
4. Put the `before -> after` line in your final report.

If the release failed, report that. Don't install a local build in its place.
