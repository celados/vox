import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const APP_DIR = '.vox'
const CACHE_APP_NAME = 'vox'

export type CacheDirOptions = {
	platform?: NodeJS.Platform
	env?: NodeJS.ProcessEnv
	home?: string
}

export function voxHome(): string {
	return process.env.VOX_HOME
		? resolve(expandHome(process.env.VOX_HOME))
		: join(homedir(), APP_DIR)
}

/**
 * Resolve the platform cache directory:
 * - `VOX_CACHE_DIR` overrides everything
 * - `VOX_HOME` isolates cache under `<VOX_HOME>/cache` (used by tests)
 * - macOS (`darwin`): `~/Library/Caches/vox`
 * - Linux / other: `$XDG_CACHE_HOME/vox` or `~/.cache/vox`
 */
export function voxCacheDir(options: CacheDirOptions = {}): string {
	const platform = options.platform ?? process.platform
	const env = options.env ?? process.env
	const home = options.home ?? homedir()

	if (env.VOX_CACHE_DIR) {
		return resolve(expandHome(env.VOX_CACHE_DIR, home))
	}
	if (env.VOX_HOME) {
		return join(resolve(expandHome(env.VOX_HOME, home)), 'cache')
	}
	if (platform === 'darwin') {
		return join(home, 'Library', 'Caches', CACHE_APP_NAME)
	}
	const xdgCache = env.XDG_CACHE_HOME
		? resolve(expandHome(env.XDG_CACHE_HOME, home))
		: join(home, '.cache')
	return join(xdgCache, CACHE_APP_NAME)
}

export function expandHome(path: string, home = homedir()): string {
	if (path.startsWith('~/')) return join(home, path.slice(2))
	return path
}

export function tilde(path: string): string {
	const home = homedir()
	if (path === home) return '~'
	if (path.startsWith(home + '/')) return '~' + path.slice(home.length)
	return path
}
