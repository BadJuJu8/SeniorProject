import { Item, Stagger } from '../../deck'
import { SlideDef, windowFromNotes } from '../types'
import { cite, RefKey } from './shared'

const notes = `0:05 to 0:35. The tools. Wazuh is the SIEM; it is free and has an API my tests can query. Sigma is a vendor-neutral rule format, so each detection is portable. Atomic Red Team supplies the scripted attacks, each mapped to MITRE ATT&CK, which is how I name and track every technique. Ansible deploys the rules the same way every time. And Gitea Actions runs the pipeline, self-hosted inside the lab, so no attack traffic ever leaves it.`

const tools: { name: string; key: RefKey; why: string }[] = [
  { name: 'Wazuh', key: 'wazuh', why: 'Open-source SIEM with an API the tests can query.' },
  { name: 'Sigma', key: 'sigma', why: 'Vendor-neutral rule format, so each detection is portable.' },
  { name: 'Atomic Red Team', key: 'atomic', why: 'Scripted, repeatable attacks to test against.' },
  { name: 'Ansible', key: 'ansible', why: 'Deploys rules to the manager the same way every time.' },
  { name: 'Gitea Actions', key: 'gitea', why: 'Self-hosted CI, so attacks never leave the lab.' },
  { name: 'MITRE ATT&CK', key: 'attack', why: 'Common names and ids for every technique.' },
]

function Tools() {
  return (
    <div className="content">
      <Stagger>
        <Item className="eyebrow">TOOLS AND SOFTWARE</Item>
        <Item>
          <h1 className="headline">Six tools, and why each was chosen</h1>
        </Item>
        <div className="fin-tools">
          {tools.map((t) => (
            <Item key={t.name} className="fin-tools-row">
              <span className="fin-tools-name mono">
                {t.name} <span className="muted">{cite(t.key)}</span>
              </span>
              <span className="fin-tools-why">{t.why}</span>
            </Item>
          ))}
        </div>
      </Stagger>
    </div>
  )
}

export const tools5: SlideDef = {
  id: 'tools',
  section: 'tools',
  fragments: 0,
  notes,
  timeWindow: windowFromNotes(notes),
  Component: Tools,
}
