import { argc } from '@celados/argc/vite'
import { harness, ignore } from '@celados/harness'
import { readFileSync } from 'node:fs'
import { defineConfig, type Plugin } from 'vite-plus'

const TEXT_IMPORT =
	/(\bfrom\s*)(['"])([^'"]+)\2\s*with\s*\{\s*type:\s*(['"])text\4\s*\}/g
const TEXT_SUFFIX = '?bun-text'

/**
 * Bun's `import x from '../python/runtime.py' with { type: 'text' }` (the
 * embedded speaker runtime), which Rolldown would parse as a module: the
 * import resolves as usual and loads as the file's text.
 */
function bunTextImports(): Plugin {
	return {
		name: 'vox:bun-text-imports',
		enforce: 'pre',
		transform(code) {
			if (!code.includes('text')) return null
			const next = code.replace(
				TEXT_IMPORT,
				(_, from: string, q: string, spec: string) =>
					`${from}${q}${spec}${TEXT_SUFFIX}${q}`,
			)
			return next === code ? null : { code: next, map: null }
		},
		async resolveId(source, importer) {
			if (!source.endsWith(TEXT_SUFFIX)) return null
			const resolved = await this.resolve(
				source.slice(0, -TEXT_SUFFIX.length),
				importer,
				{ skipSelf: true },
			)
			return resolved ? `${resolved.id}${TEXT_SUFFIX}` : null
		},
		load(id) {
			if (!id.endsWith(TEXT_SUFFIX)) return null
			const text = readFileSync(id.slice(0, -TEXT_SUFFIX.length), 'utf8')
			return `export default ${JSON.stringify(text)}`
		},
	}
}

/**
 * Test-only (`VOX_TRACE_BUILD=<outDir>`, see src/dist.test.ts): each command
 * module and heavy domain module prints `load:<name>` to stderr when
 * evaluated, so a test sees exactly what a run initializes.
 */
const traceDir = process.env.VOX_TRACE_BUILD
const TRACED =
	/\/src\/(commands\/\w+|config|hear|notify|tts|vocab|speakers|speaker-runtime)\.ts$/

function traceLoads(): Plugin {
	return {
		name: 'vox:trace-loads',
		transform(code, id) {
			const hit = TRACED.exec(id.split('?')[0]!)
			if (!hit) return null
			return {
				code: `process.stderr.write('load:${hit[1]}\\n');\n${code}`,
				map: null,
			}
		},
	}
}

// Lint, format and staged checks come from harness. The build compiles
// src/docs and commands.md into one executable bundle, dist/vox; every
// command module stays lazily evaluated.
export default defineConfig({
	...harness(ignore('python/**')),
	plugins: [
		bunTextImports(),
		argc({ entry: 'src/index.ts', target: 'node' }),
		...(traceDir ? [traceLoads()] : []),
	],
	ssr: { noExternal: true },
	build: {
		ssr: 'src/main.ts',
		outDir: traceDir ?? 'dist',
		emptyOutDir: false,
		minify: true,
		rolldownOptions: {
			output: { entryFileNames: 'vox', codeSplitting: false },
		},
	},
})
