import { Item, Stagger } from '../../deck'
import { SlideDef, windowFromNotes } from '../types'
import { ACCESSED, PROFESSOR, REFS } from './shared'

const notes = `Leave this up during questions. Thank the professor and the class.`

function References() {
  return (
    <div className="content">
      <Stagger>
        <Item className="eyebrow">THANK YOU / REFERENCES</Item>
        <Item>
          <h1 className="headline">
            Thank you. <em>Questions?</em>
          </h1>
        </Item>
        <Item className="body-sm muted fin-thanks">Special thanks to {PROFESSOR} and the CSC/ITC 492 class.</Item>
        <ol className="fin-refs">
          {REFS.map((r, i) => (
            <Item key={r.key} className="fin-ref">
              <span className="mono muted">[{i + 1}]</span>
              <span>
                {r.org}, “{r.title},” {r.site}. <span className="mono fin-ref-url">{r.url}</span> ({ACCESSED}).
              </span>
            </Item>
          ))}
        </ol>
      </Stagger>
    </div>
  )
}

export const references: SlideDef = {
  id: 'references',
  section: 'references',
  fragments: 0,
  notes,
  timeWindow: windowFromNotes(notes),
  Component: References,
}
