import { Item, Stagger } from '../../deck'
import { SlideDef, windowFromNotes } from '../types'
import { COURSE, PRESENTER, PROFESSOR, PROJECT_TITLE, SECTION, TERM } from './shared'

const notes = `0:00 to 0:05. I’m Robert Garcia, and my project is Detection-as-Code.`

function Title() {
  return (
    <div className="content">
      <Stagger className="fin-title-block">
        <Item className="eyebrow">CSUDH / FINAL PRESENTATION</Item>
        <Item>
          <h1 className="headline headline--display">{PROJECT_TITLE}</h1>
        </Item>
        <Item className="body muted fin-title-sub">
          Every rule change fires a real <em>attack</em>. The build passes only if the <em>alert</em> fires.
        </Item>
      </Stagger>
      <div className="fin-title-meta mono">
        <div>{PRESENTER}</div>
        <div className="muted">
          {COURSE}{SECTION ? ` / ${SECTION}` : ''}
        </div>
        <div className="muted">
          {PROFESSOR} / {TERM}
        </div>
      </div>
    </div>
  )
}

export const title: SlideDef = {
  id: 'title',
  section: 'title',
  fragments: 0,
  notes,
  timeWindow: windowFromNotes(notes),
  Component: Title,
}
