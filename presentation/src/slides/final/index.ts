import './final.css'
import { SlideDef } from '../types'
import { title } from './01-title'
import { intro } from './02-intro'
import { pipeline } from './03-pipeline'
import { lab } from './04-lab'
import { tools5 } from './05-tools'
import { rule } from './06-rule'
import { results } from './07-results'
import { demo } from './08-demo'
import { references } from './09-references'

/** Final presentation: 3:00 of talking (slides 1 to 7), then the demo, then references. */
export const finalSlides: SlideDef[] = [title, tools5, intro, pipeline, lab, rule, results, demo, references]
