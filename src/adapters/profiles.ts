// The profiles of models and efforts, for every project. They are the person's: nothing of a project says anything here.
import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { XsidianError } from '../core/errors.ts'
import { EFFORTS, isReview, PHASES, type Phase, type Profile } from './config.ts'
import { visible } from './report.ts'
import { changeSettings, loadSettings } from './settings.ts'
import { DATA_FOLDER, folder } from './task-store.ts'

export interface Profiles {
  default: string
  profiles: Record<string, Profile>
}

/** The one there is before anything is saved. */
const FIRST = 'current'

/** Every object has them, so they are no name. */
const RESERVED = ['__proto__', 'constructor', 'prototype']

const Name = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)
  .refine((name) => !RESERVED.includes(name))

const Row = z.strictObject({ model: z.string().min(1).optional(), effort: z.enum(EFFORTS).optional() })

const Rows = z.strictObject(Object.fromEntries(PHASES.map((phase) => [phase, Row.optional()])) as Record<Phase, z.ZodOptional<typeof Row>>)

const Stored = z
  .strictObject({ default: Name, profiles: z.record(Name, Rows) })
  .refine((stored) => Object.hasOwn(stored.profiles, stored.default), { message: 'it is not a profile of the file', path: ['default'] })

const file = (home: string) => join(home, DATA_FOLDER, 'profiles.json')

/** Undefined when there is no file. */
async function readProfiles(home: string): Promise<Profiles | undefined> {
  const path = file(home)
  let source: string
  try {
    source = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new XsidianError(`Cannot read ${path}: ${(error as Error).message}`)
  }

  let json: unknown
  try {
    json = JSON.parse(source)
  } catch {
    throw new XsidianError(`${path} is not valid JSON`)
  }

  // Zod leaves this key out of a record without saying so, and the next write would lose it.
  const named = (json as { profiles?: unknown } | null)?.profiles
  if (named && typeof named === 'object' && Object.hasOwn(named, '__proto__')) throw new XsidianError(`Invalid ${path}:\n__proto__ cannot name a profile`)
  const result = Stored.safeParse(json)
  if (!result.success) throw new XsidianError(`Invalid ${path}:\n${visible(z.prettifyError(result.error))}`)
  return result.data
}

/** What there is before the file: one profile, with the model the old /model saved for every agent. Those of a review follow the verifier. */
async function firstProfiles(home: string): Promise<Profiles> {
  const { model } = await loadSettings(home)
  const rows: Profile = model ? Object.fromEntries(PHASES.filter((phase) => !isReview(phase)).map((phase) => [phase, { model }])) : {}
  return { default: FIRST, profiles: { [FIRST]: rows } }
}

export async function loadProfiles(home: string): Promise<Profiles> {
  return (await readProfiles(home)) ?? firstProfiles(home)
}

/** Written apart and renamed, so a write that is cut leaves no half file. */
async function writeProfiles(home: string, profiles: Profiles): Promise<void> {
  const data = await folder(join(home, DATA_FOLDER))
  const temporary = join(data, `profiles-${randomUUID()}.tmp`)
  try {
    await writeFile(temporary, `${JSON.stringify(Stored.parse(profiles), null, 2)}\n`, { flag: 'wx' })
    await rename(temporary, file(home))
  } finally {
    await rm(temporary, { force: true })
  }
}

/** Reads the file again, so only what `change` names is changed. */
async function changeProfiles(home: string, change: (profiles: Profiles) => void): Promise<Profiles> {
  const found = await readProfiles(home)
  const profiles = found ?? (await firstProfiles(home))
  change(profiles)
  await writeProfiles(home, profiles)
  // The first write holds what was saved there. The save is done, and the file wins over a model left in the settings.
  if (!found && (await loadSettings(home)).model) await changeSettings(home, { model: undefined }).catch(() => {})
  return profiles
}

function named(name: string): string {
  if (Name.safeParse(name).success) return name
  throw new XsidianError(
    `"${visible(name)}" cannot name a profile: use letters, numbers, ".", "_" and "-", starting with a letter or a number, up to 64, and not ${RESERVED.join(', ')}.`,
  )
}

const has = ({ profiles }: Profiles, name: string) => Object.hasOwn(profiles, name)

function free(profiles: Profiles, name: string): string {
  if (has(profiles, named(name))) throw new XsidianError(`There is already a profile called ${name}.`)
  return name
}

function there(profiles: Profiles, name: string): string {
  if (!has(profiles, name)) throw new XsidianError(`There is no profile called ${visible(name)}.`)
  return name
}

/** Gives the profile these rows, making it if there is none. */
export async function saveProfile(home: string, name: string, rows: Profile): Promise<Profiles> {
  return changeProfiles(home, ({ profiles }) => void (profiles[named(name)] = rows))
}

/** A new one, under a name that is free. */
export async function createProfile(home: string, name: string, rows: Profile): Promise<Profiles> {
  return changeProfiles(home, (stored) => void (stored.profiles[free(stored, name)] = rows))
}

/** Saves it and makes it the default, in one write. */
export async function setDefaultProfile(home: string, name: string, rows: Profile): Promise<Profiles> {
  return changeProfiles(home, (stored) => {
    stored.profiles[named(name)] = rows
    stored.default = name
  })
}

export async function renameProfile(home: string, from: string, to: string): Promise<Profiles> {
  return changeProfiles(home, (stored) => {
    const rows = stored.profiles[there(stored, from)]!
    stored.profiles[free(stored, to)] = rows
    delete stored.profiles[from]
    if (stored.default === from) stored.default = to
  })
}

export async function deleteProfile(home: string, name: string): Promise<Profiles> {
  return changeProfiles(home, (stored) => {
    if (there(stored, name) === stored.default) throw new XsidianError(`${name} is the default profile: make another one the default first.`)
    delete stored.profiles[name]
  })
}
