import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { loadConfig } from './config.ts'
import { voxCacheDir } from './paths.ts'

const temps: string[] = []

afterEach(() => {
	while (temps.length > 0) {
		const dir = temps.pop()
		if (dir) rmSync(dir, { recursive: true, force: true })
	}
})

describe('voxCacheDir', () => {
	test('uses ~/Library/Caches/vox on macOS', () => {
		expect(
			voxCacheDir({ platform: 'darwin', env: {}, home: '/Users/alice' }),
		).toBe('/Users/alice/Library/Caches/vox')
	})

	test('uses ~/.cache/vox on Linux when XDG_CACHE_HOME is unset', () => {
		expect(
			voxCacheDir({ platform: 'linux', env: {}, home: '/home/alice' }),
		).toBe('/home/alice/.cache/vox')
	})

	test('uses $XDG_CACHE_HOME/vox on Linux when XDG_CACHE_HOME is set', () => {
		expect(
			voxCacheDir({
				platform: 'linux',
				env: { XDG_CACHE_HOME: '/var/cache/alice' },
				home: '/home/alice',
			}),
		).toBe('/var/cache/alice/vox')
	})

	test('expands tilde in XDG_CACHE_HOME', () => {
		expect(
			voxCacheDir({
				platform: 'linux',
				env: { XDG_CACHE_HOME: '~/my-cache' },
				home: '/home/alice',
			}),
		).toBe('/home/alice/my-cache/vox')
	})

	test('isolates cache under VOX_HOME when VOX_HOME is set', () => {
		expect(
			voxCacheDir({
				platform: 'darwin',
				env: { VOX_HOME: '/tmp/vox-test-home' },
				home: '/Users/alice',
			}),
		).toBe('/tmp/vox-test-home/cache')
	})

	test('prefers VOX_CACHE_DIR over VOX_HOME and OS defaults', () => {
		expect(
			voxCacheDir({
				platform: 'darwin',
				env: {
					VOX_HOME: '/tmp/vox-test-home',
					VOX_CACHE_DIR: '~/custom-vox-cache',
				},
				home: '/Users/alice',
			}),
		).toBe('/Users/alice/custom-vox-cache')
	})

	test('loadConfig with explicit dir keeps cache inside that dir', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'vox-config-'))
		temps.push(dir)
		const cfg = await loadConfig(dir)
		expect(cfg.dir).toBe(dir)
		expect(cfg.cacheDir).toBe(join(dir, 'cache'))
	})
})
