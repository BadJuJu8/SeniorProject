import { Item, Stagger } from '../../deck'
import { DataTable } from '../../components/DataTable'
import { SlideDef, windowFromNotes } from '../types'

const notes = `2:35 to 3:00. Results. Four techniques have rules. Kerberoasting and AS-REP roasting pass the full pipeline. DCSync and Pass-the-Hash fire on the real attack in the lab. Pass-the-Hash was the hardest to automate. It needs Mimikatz, which Windows Defender blocks, and the test opens a command window that never closes, so the pipeline run times out. Future work is a clean automated run for it. Now the demo.`

const rows = [
  ['Kerberoasting', 'T1558.003', '100201', <span key="s" className="pass">Green end-to-end in CI</span>],
  ['AS-REP roasting', 'T1558.004', '100211', <span key="s" className="pass">Green end-to-end in CI</span>],
  ['DCSync', 'T1003.006', '100221', 'Live-verified on a real attack'],
  ['Pass-the-Hash', 'T1550.002', '100231', 'Live-verified on a real attack'],
]

function Results() {
  return (
    <div className="content">
      <Stagger>
        <Item className="eyebrow">RESULTS AND FUTURE WORK</Item>
        <Item>
          <h1 className="headline">
            Four attacks, <em>four rules</em>
          </h1>
        </Item>
      </Stagger>
      <DataTable
        delay={0.2}
        size={32}
        className="fin-results"
        columns={[
          { header: 'Technique', width: '460px' },
          { header: 'ATT&CK', width: '260px', mono: true },
          { header: 'Rule', width: '220px', mono: true },
          { header: 'Status', width: '1fr' },
        ]}
        rows={rows}
      />
      <Stagger delay={0.5} className="fin-notes">
        <Item className="fin-note">
          <span className="label">CHALLENGE</span>
          <span>
            Pass-the-Hash needs Mimikatz. Defender blocks it, and the test opens a window that never closes, so the
            pipeline run times out.
          </span>
        </Item>
        <Item className="fin-note">
          <span className="label">FUTURE WORK</span>
          <span>A clean automated Pass-the-Hash run. Tune DCSync for service accounts.</span>
        </Item>
      </Stagger>
    </div>
  )
}

export const results: SlideDef = {
  id: 'results',
  section: 'results',
  fragments: 0,
  notes,
  timeWindow: windowFromNotes(notes),
  Component: Results,
}
