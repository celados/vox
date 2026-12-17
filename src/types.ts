import type { AsrWord, Sentence, SttResult } from './docs/config.d.ts'
import type { Identification } from './speakers.ts'

export type { AsrWord, Sentence }

export type AsrResult = Omit<SttResult, 'identification'> & {
	identification?: Identification
}

export type Hotword = {
	text: string
	weight: number
	lang?: string
}

export type VocabularyInfo = {
	id: string
	status: string
	target_model?: string
	created?: string
	modified?: string
}

export type ClonedVoice = {
	voice: string
	status?: string
	target_model?: string
	created?: string
}

export type TaskProgress = (status: string, elapsedMs: number) => void

export function asrWords(result: AsrResult): AsrWord[] {
	const words: AsrWord[] = []
	for (const sentence of result.sentences ?? []) {
		words.push(...(sentence.words ?? []))
	}
	return words
}
