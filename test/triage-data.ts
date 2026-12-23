import type { Triage } from '../src/core/schemas.ts'

/** A triage answer for a small, understood change. Each test overrides what it needs. */
export function triageData(overrides: Partial<Triage> = {}): Triage {
  return {
    intent: 'change',
    evidence: 'enough',
    focuses: [],
    openQuestions: [],
    resumable: true,
    layers: [],
    risks: [],
    summary: 'Add an alias',
    ...overrides,
  }
}
