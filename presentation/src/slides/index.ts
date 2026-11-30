import { SlideDef } from './types'
import { cover } from './01-cover'
import { tools } from './02-tools'
import { problem } from './03-problem'
import { built } from './04-built'
import { proof } from './05-proof'
import { lessons } from './06-lessons'
import { flaw } from './07-flaw'
import { next } from './08-next'
import { backup } from './09-backup'
import { backupRule } from './10-backup-rule'
import { backupCreds } from './11-backup-creds'
import { backupLimits } from './12-backup-limits'
import { backupDecisions } from './13-backup-decisions'
import { finalSlides } from './final'

/** The midpoint deck (October 2026), kept for reference. */
export const midpointSlides: SlideDef[] = [
  cover,
  tools,
  problem,
  built,
  proof,
  lessons,
  flaw,
  next,
  backup,
  backupRule,
  backupCreds,
  backupLimits,
  backupDecisions,
]

/**
 * The deck that is shown, in order. A slide and its notes live in the same module.
 * To show the midpoint deck again, set this to `midpointSlides`.
 */
export const slides: SlideDef[] = finalSlides

export type { SlideDef }
