// What the profiles come to with the packages there are.
import { namesProvider, PHASES, type NamedProfile, type Phase } from './config.ts'
import { modelsOf, type Loaded } from './extensions.ts'
import { visible } from './report.ts'

/** A model of a profile that no package gives is said, and its row is left out, so what comes after it is used. */
export function withoutGone(profile: NamedProfile, loaded: Loaded, print: (text: string) => void): NamedProfile {
  const given = new Set(modelsOf(loaded).map((model) => model.id))
  const gone = new Map<string, Phase[]>()
  const rows = { ...profile.rows }
  for (const phase of PHASES) {
    const model = rows[phase]?.model
    if (!model || !namesProvider(model) || given.has(model)) continue
    gone.set(model, [...(gone.get(model) ?? []), phase])
    delete rows[phase]
  }
  for (const [model, phases] of gone) {
    print(`Profile ${visible(profile.name)}: ${visible(model)}, of ${phases.join(', ')}, is of no installed package, so it is not used.\n`)
  }
  return { name: profile.name, rows }
}
