// What a request needs, decided from what triage observed. The model has no say here.
import type { Triage } from './schemas.ts'

export interface Route {
  name: 'clarify' | 'stop' | 'explore' | 'answer' | 'ask' | 'small' | 'large'
  reason: string
}

/** The steps that are taken at most once. */
export interface Progress {
  clarified: boolean
  explored: boolean
  decided: boolean
}

/** The first line that applies wins. */
export function route({ intent, evidence, openQuestions, resumable, layers }: Triage, done: Progress): Route {
  if (intent === 'unclear') {
    return done.clarified
      ? { name: 'stop', reason: 'The request is still unclear.' }
      : { name: 'clarify', reason: 'The request is unclear.' }
  }
  if (evidence === 'needs_exploration' && !done.explored) {
    return { name: 'explore', reason: 'The code needs a closer look.' }
  }
  if (intent === 'question') return { name: 'answer', reason: 'It is a question, so nothing changes.' }
  if (openQuestions.length > 0 && !done.decided) return { name: 'ask', reason: 'There is a decision to make first.' }

  if (layers.length > 1) return { name: 'large', reason: `It touches ${layers.join(', ')}: too much for one worker.` }

  return resumable
    ? { name: 'small', reason: 'The request and the diff are enough to finish it.' }
    : { name: 'large', reason: 'It cannot be resumed from the request and the diff alone.' }
}
