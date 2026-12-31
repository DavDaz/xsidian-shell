// What the view of the profiles does to their file and to the models of the session.
import { followed, namesProvider, PHASES, resolveModel, sameRows, type Config, type ModelFlags, type NamedProfile, type Phase, type Profile } from './config.ts'
import { modelsOf, sentEffort, type Loaded } from './extensions.ts'
import { catalogModel, type ModelEntry } from './catalog.ts'
import { listedModels, listModels, type Offered } from './models.ts'
import { createProfile, deleteProfile, renameProfile, saveProfile, setDefaultProfile } from './profiles.ts'
import { visible } from './report.ts'
import { XsidianError } from '../core/errors.ts'
import type { ProfileActions } from './tui/profiles.ts'

type Models = Pick<ModelFlags, 'picked' | 'used' | 'defaults'>

export interface ProfileSession {
  home: string
  config: Config
  /** Changed as the profiles are used, renamed or saved. */
  flags: ModelFlags
  loaded: Loaded
  /** Gives the session other profiles, moving the conversation. Throws, changing nothing, when it cannot. */
  apply(changes: Models): Promise<void>
  /** Tests pass their own, so AWS is not asked. */
  offered?: Offered
}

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

export function profileActions({ home, config, flags, loaded, apply, offered }: ProfileSession): ProfileActions {
  const inUse = () => (flags.used ?? flags.defaults)!.name

  /** Applied first, so that a model that cannot be opened writes nothing, and put back when the write fails. */
  async function applied<T>(changes: Models, write: () => Promise<T>): Promise<T> {
    const before = { picked: flags.picked, used: flags.used, defaults: flags.defaults }
    await apply(changes)
    try {
      return await write()
    } catch (error) {
      await apply(before).catch((kept: unknown) => {
        throw new XsidianError(`${(error as Error).message}\nNothing was saved, and this session goes on with what was not saved: ${(kept as Error).message}`)
      })
      throw error
    }
  }

  /** What the session calls these profiles is changed, and what they give it is not. */
  function rename(from: string, to: string): void {
    if (flags.used?.name === from) flags.used = { ...flags.used, name: to }
    if (flags.defaults?.name === from) flags.defaults = { ...flags.defaults, name: to }
  }

  /** Asked once for as long as these actions are, which is while the view is open, unless something could not be read. */
  let found: Promise<{ all: ModelEntry[]; notes: string[] }> | undefined
  async function search(): Promise<{ all: ModelEntry[]; notes: string[] }> {
    const notes: string[] = []
    const all = await listModels(resolveModel(config, flags, 'chat'), modelsOf(loaded), (text) => notes.push(text.trim()), offered)
    return { all, notes }
  }

  return {
    inUse,
    sessionHas: (profile) => {
      const given = (flags.used ?? flags.defaults)!
      const kept = (one: NamedProfile) => withoutGone(one, loaded, () => {}).rows
      return profile.name === inUse() && sameRows(kept(given), kept(profile))
    },
    resolve: (profile, phase) => {
      const rows = withoutGone(profile, loaded, () => {})
      // Another one is shown as it would be once used, which forgets what /model picked.
      const given: ModelFlags =
        profile.name !== inUse() ? { ...flags, picked: undefined, used: rows } : flags.used ? { ...flags, used: rows } : { ...flags, defaults: rows }
      return resolveModel(config, given, phase).model
    },
    efforts: (model) => {
      if (!namesProvider(model)) return catalogModel(model)?.efforts ?? []
      const found = modelsOf(loaded).find((one) => one.id === model)
      return found && (found.efforts ?? [])
    },
    current: () => {
      const now = (phase: Phase) => {
        const resolved = resolveModel(config, flags, phase)
        const effort = sentEffort(loaded, resolved)
        return { model: resolved.model, ...(effort ? { effort } : {}) }
      }
      // One that runs as the one it follows is left out, so that it goes on following it.
      const follows = (phase: Phase) => {
        const other = followed(phase)
        return other !== undefined && now(phase).model === now(other).model && now(phase).effort === now(other).effort
      }
      return Object.fromEntries(PHASES.filter((phase) => !follows(phase)).map((phase) => [phase, now(phase)])) as Profile
    },
    models: async (current) => {
      const asked = (found ??= search())
      const forget = () => void (found === asked && (found = undefined))
      const { all, notes } = await asked.catch((error: unknown) => {
        forget()
        throw error
      })
      if (notes.length > 0) forget()
      return { ...listedModels(all, current), notes }
    },
    save: async (name, rows) => {
      const profile = { name, rows }
      const changes: Models = {
        ...(flags.defaults?.name === name ? { defaults: profile } : {}),
        ...(flags.used?.name === name ? { used: profile } : {}),
      }
      if (name === inUse()) return applied(changes, () => saveProfile(home, name, rows))
      const saved = await saveProfile(home, name, rows)
      // The default while another is used: nothing runs on it until the next time.
      Object.assign(flags, changes)
      return saved
    },
    use: (name, rows) => apply({ used: { name, rows }, picked: undefined }),
    makeDefault: (name, rows) => {
      const profile = { name, rows }
      return applied({ used: profile, defaults: profile, picked: undefined }, () => setDefaultProfile(home, name, rows))
    },
    create: (name, rows) => createProfile(home, name, rows),
    rename: async (from, to) => {
      const saved = await renameProfile(home, from, to)
      rename(from, to)
      return saved
    },
    remove: async (name) => {
      const saved = await deleteProfile(home, name)
      // No profile can be called so, and one made later with its name is not the one in use.
      rename(name, `${name} (deleted)`)
      return saved
    },
  }
}
