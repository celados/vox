import { expect, test } from 'bun:test'

import { DashScopeFiletransClient } from './dashscope-filetrans.ts'

function serveFakeDashScope(
	onTaskPoll: (attempt: number) => Response | Promise<Response>,
) {
	let polls = 0
	const server: ReturnType<typeof Bun.serve> = Bun.serve({
		port: 0,
		hostname: '127.0.0.1',
		async fetch(req): Promise<Response> {
			const url = new URL(req.url)
			if (url.pathname === '/uploads') {
				return Response.json({
					data: {
						upload_host: `http://127.0.0.1:${server.port}/oss-upload`,
						upload_dir: 'tmp',
						oss_access_key_id: 'ak',
						signature: 'sig',
						policy: 'pol',
						x_oss_object_acl: 'private',
						x_oss_forbid_overwrite: 'true',
					},
				})
			}
			if (url.pathname === '/oss-upload') {
				return new Response('', { status: 200 })
			}
			if (url.pathname === '/services/audio/asr/transcription') {
				return Response.json({ output: { task_id: 'task-abc-123' } })
			}
			if (url.pathname === '/tasks/task-abc-123') {
				polls += 1
				return await onTaskPoll(polls)
			}
			if (url.pathname === '/transcript.json') {
				return Response.json({
					properties: { original_duration_in_milliseconds: 1000 },
					transcripts: [{ text: 'hello world', sentences: [] }],
				})
			}
			return new Response('not found', { status: 404 })
		},
	})
	return { server, getPolls: () => polls }
}

test('awaitTask retries transient 5xx and 429 then succeeds', async () => {
	const { server, getPolls } = serveFakeDashScope((attempt) => {
		if (attempt === 1)
			return new Response('<html>502 Bad Gateway</html>', { status: 502 })
		if (attempt === 2)
			return new Response('{"code":"Throttling"}', { status: 429 })
		return Response.json({
			output: {
				task_status: 'SUCCEEDED',
				results: [
					{
						transcription_url: `http://127.0.0.1:${server.port}/transcript.json`,
					},
				],
			},
		})
	})
	try {
		const client = new DashScopeFiletransClient(
			'sk-test',
			`http://127.0.0.1:${server.port}`,
			{ pollIntervalMs: 5, taskTimeoutMs: 5_000, maxPollRetries: 3 },
		)
		const result = await client.transcribeFile('a.wav', new Uint8Array([1]), {
			model: 'fun-asr',
		})
		expect(result.text).toBe('hello world')
		expect(getPolls()).toBe(3)
	} finally {
		await server.stop(true)
	}
})

test('awaitTask fails immediately on non-429 4xx with taskId in error', async () => {
	const { server, getPolls } = serveFakeDashScope(() =>
		Response.json(
			{ code: 'InvalidApiKey', message: 'bad key' },
			{ status: 401 },
		),
	)
	try {
		const client = new DashScopeFiletransClient(
			'sk-test',
			`http://127.0.0.1:${server.port}`,
			{ pollIntervalMs: 5, taskTimeoutMs: 5_000, maxPollRetries: 3 },
		)
		await expect(
			client.transcribeFile('a.wav', new Uint8Array([1]), {
				model: 'fun-asr',
			}),
		).rejects.toThrow(/task-abc-123.*401/)
		expect(getPolls()).toBe(1)
	} finally {
		await server.stop(true)
	}
})

test('awaitTask retries transient network errors and fails with taskId after maxPollRetries', async () => {
	let pollAttempts = 0
	const fetcher = (async (input: string | URL | Request) => {
		const url = String(input)
		if (url.includes('/uploads')) {
			return Response.json({
				data: {
					upload_host: 'http://fake.local/oss',
					upload_dir: 'tmp',
					oss_access_key_id: 'ak',
					signature: 'sig',
					policy: 'pol',
					x_oss_object_acl: 'private',
					x_oss_forbid_overwrite: 'true',
				},
			})
		}
		if (url.includes('/oss')) return new Response('', { status: 200 })
		if (url.includes('/transcription'))
			return Response.json({ output: { task_id: 'task-net-99' } })
		if (url.includes('/tasks/task-net-99')) {
			pollAttempts += 1
			throw new Error('ECONNRESET')
		}
		return new Response('not found', { status: 404 })
	}) as typeof fetch

	const client = new DashScopeFiletransClient('sk-test', 'http://fake.local', {
		pollIntervalMs: 5,
		taskTimeoutMs: 5_000,
		maxPollRetries: 2,
		fetcher,
	})
	await expect(
		client.transcribeFile('a.wav', new Uint8Array([1]), { model: 'fun-asr' }),
	).rejects.toThrow(/task-net-99.*ECONNRESET/)
	expect(pollAttempts).toBe(3)
})

test('awaitTask stops at taskTimeoutMs and includes taskId', async () => {
	const { server } = serveFakeDashScope(() =>
		Response.json({ output: { task_status: 'RUNNING' } }),
	)
	try {
		const client = new DashScopeFiletransClient(
			'sk-test',
			`http://127.0.0.1:${server.port}`,
			{ pollIntervalMs: 10, taskTimeoutMs: 40, maxPollRetries: 3 },
		)
		await expect(
			client.transcribeFile('a.wav', new Uint8Array([1]), {
				model: 'fun-asr',
			}),
		).rejects.toThrow(/task-abc-123.*timed out/)
	} finally {
		await server.stop(true)
	}
})
