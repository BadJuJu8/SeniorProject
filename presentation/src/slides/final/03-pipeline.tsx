import { Item, Stagger } from '../../deck'
import { SlideDef, windowFromNotes } from '../types'

const notes = `1:05 to 1:50. This is the method. I commit a rule change. Validate tests the rule offline with saved logs of a real attack. Stage-candidate copies this commit’s rule onto the Wazuh manager under its own candidate id, next to the live rule. Detect then fires the real attack on the Windows machine with Atomic Red Team, and the alert has to come from the candidate id. An alert from the old rule does not count. Only then does promote deploy the real rule with Ansible, and verify-deploy confirms it loaded. If any step fails, discard-candidate removes the candidate and the live rule is untouched.`

/* Job names are the real ones in .gitea/workflows/detect.yml. */
const steps = [
  { name: 'commit', desc: 'Push a rule change to Gitea.' },
  { name: 'validate', desc: 'Test the rule offline with saved logs of a real attack.' },
  { name: 'stage-candidate', desc: 'Stage this commit’s rule beside the live one, under a candidate id.' },
  { name: 'detect', desc: 'Fire the real attack. The alert must carry the candidate id.', accent: true },
  { name: 'promote', desc: 'Ansible deploys the real rule and removes the candidate.' },
  { name: 'verify-deploy', desc: 'Confirm the rule loaded on the manager.' },
]

function Pipeline() {
  return (
    <div className="content">
      <Stagger>
        <Item className="eyebrow">METHODOLOGY / THE PIPELINE</Item>
        <Item>
          <h1 className="headline">
            One commit, <em>six steps</em>, one real attack
          </h1>
        </Item>
        <div className="fin-flow">
          {steps.map((s, i) => (
            <Item key={s.name} className={`fin-step box ${s.accent ? 'fin-step--accent' : ''}`}>
              <div className="fin-step-num mono">{String(i + 1).padStart(2, '0')}</div>
              <div className="fin-step-name mono">{s.name}</div>
              <div className="fin-step-desc">{s.desc}</div>
            </Item>
          ))}
        </div>
        <Item className="fin-fail">
          <span className="mono accent">on failure / discard-candidate</span>
          <span>The candidate is removed. The live rule stays exactly as it was.</span>
        </Item>
      </Stagger>
      <div className="bottom-line">The attack is judged by this commit’s rule, not the one already deployed.</div>
    </div>
  )
}

export const pipeline: SlideDef = {
  id: 'pipeline',
  section: 'methodology',
  fragments: 0,
  notes,
  timeWindow: windowFromNotes(notes),
  Component: Pipeline,
}
