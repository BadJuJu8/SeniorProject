import { Item, Stagger } from '../../deck'
import { SlideDef, windowFromNotes } from '../types'

const notes = `0:05 to 0:35. Security teams write detection rules, but most rules are only checked for syntax. Nobody proves they fire on a real attack. My goal was a pipeline that does. Every time I change a rule, a real attack runs in my lab, and the build passes only if that rule raises the alert. Three smaller goals: cover four Active Directory attacks, keep every rule in git, and never let an untested rule reach the live system.`

const goals = [
  'Detect four Active Directory credential attacks.',
  'Keep every rule in git, reviewed and versioned like code.',
  'Never deploy a rule that has not caught the real attack.',
]

function Intro() {
  return (
    <div className="content">
      <Stagger>
        <Item className="eyebrow">INTRODUCTION</Item>
        <Item>
          <h1 className="headline">
            Prove a detection rule works <em>before</em> it ships
          </h1>
        </Item>
        <Item className="body fin-intro-goal">
          Main goal: a pipeline where a rule change launches a real attack, and the build passes only if that rule
          catches it.
        </Item>
        <Item className="label fin-intro-label">SMALLER GOALS</Item>
        <div className="fin-intro-list">
          {goals.map((g, i) => (
            <Item key={g} className="problem-step">
              <span className="problem-step-num mono">{String(i + 1).padStart(2, '0')}</span>
              <span>{g}</span>
            </Item>
          ))}
        </div>
      </Stagger>
    </div>
  )
}

export const intro: SlideDef = {
  id: 'intro',
  section: 'introduction',
  fragments: 0,
  notes,
  timeWindow: windowFromNotes(notes),
  Component: Intro,
}
