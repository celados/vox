#!/usr/bin/env bun

import { createCli } from '@celados/argc'
import { latch } from '@celados/argc-latch'
import { env, file } from '@celados/argc/ref'

import packageJson from '../package.json' with { type: 'json' }
import { router } from './router.ts'
import { embedSkill } from './skill.embed.ts' with { type: 'macro' }

const app = createCli(router, {
	name: 'vox',
	version: packageJson.version,
	description:
		'Agent-facing speech to text and text to speech over Alibaba Model Studio.',
	skill: embedSkill(),
	resolvers: [env(), file(), latch()],
})

process.exit(await app.run())
