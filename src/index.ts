import { defineArgc } from '@celados/argc'
import { latch } from '@celados/argc-latch'
import { env, file } from '@celados/argc/ref'

import packageJson from '../package.json' with { type: 'json' }

// The whole CLI in one declaration. Every root key is its own lazily loaded
// module: a run initializes only the command it names, so `--help`, `@doc.*`
// and `notify.trigger` never load ASR, vocabulary or speaker code. The build
// (vite.config.ts) compiles src/docs and commands.md into dist/vox.
export default defineArgc({
	name: 'vox',
	version: packageJson.version,
	description: packageJson.description,
	summary: `Speech for agents: file transcription, voice notifications with an interactive macOS card, and TTS (Alibaba Model Studio, Xiaomi MiMo, Fish Audio), plus local speaker identification. No realtime or microphone ASR.

- Alerting, reminding or asking the user to act: \`vox notify.trigger "<text>" [--scene info|success|warn|urgent]\` (\`--scene\` is optional, default \`info\`; custom scenes: \`vox notify.list\`). It blocks until the user answers; \`--detach\` returns at once. \`vox say\` is only for one-shot playback or writing a WAV.
- Transcribing: \`vox hear <file> --lang <code>\` stores a run; \`vox export <sid> --format md|srt|vtt|txt|json\` renders it.
- Preflight: \`vox status\`. Provider keys resolve from the environment, then the vault; they are never arguments, and a missing one is for a person to fix.
- A failure carries \`$vox.error.code\`; branch on it, never on prose.

Read \`guide.md\` for your task's section; every input is in \`commands.md\`.`,
	docs: ['./docs/**/*.{md,d.ts}'],
	commands: {
		status: () => import('./commands/status.ts'),
		hear: () => import('./commands/hear.ts'),
		session: () => import('./commands/session.ts'),
		export: () => import('./commands/export.ts'),
		notify: () => import('./commands/notify.ts'),
		say: () => import('./commands/say.ts'),
		voice: () => import('./commands/voice.ts'),
		speaker: () => import('./commands/speaker.ts'),
		vocab: () => import('./commands/vocab.ts'),
		cache: () => import('./commands/cache.ts'),
	},
	resolvers: [env(), file(), latch()],
})
