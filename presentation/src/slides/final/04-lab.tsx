import { Item, Stagger } from '../../deck'
import { LabMap } from '../../components/LabMap'
import { SlideDef, windowFromNotes } from '../types'

const notes = `1:50 to 2:10.The lab is four machines on my own Proxmox server. The domain controller holds the accounts. The Windows workstation launches the attack. Wazuh is the SIEM that reads the logs and raises alerts. And netAdmin hosts Gitea and deploys the rules.`

const hosts = [
  { id: 'netadmin', name: 'netAdmin', desc: 'Gitea + Linux runner', corner: 'tl' as const },
  { id: 'wazuh', name: 'Wazuh manager', desc: 'the SIEM', corner: 'tr' as const },
  { id: 'ws', name: 'IT-RGARCIA', desc: 'Windows runner, fires the attack', corner: 'bl' as const, accent: true },
  { id: 'dc', name: 'DC01', desc: 'domain controller, the target', corner: 'br' as const },
]

const connectors = [
  { from: 'netadmin', to: 'wazuh', label: 'deploys rules (Ansible)' },
  { from: 'ws', to: 'dc', label: 'attack' },
  { from: 'ws', to: 'netadmin', label: 'gets jobs' },
  { from: 'dc', to: 'wazuh', label: 'sends logs' },
  { from: 'ws', to: 'wazuh', label: 'checks the alert', accent: true },
]

const travel: [string, string][] = [
  ['ws', 'dc'],
  ['dc', 'wazuh'],
  ['ws', 'wazuh'],
]

function Lab() {
  return (
    <div className="content built">
      <Stagger>
        <Item className="eyebrow">METHODOLOGY / LAB ARCHITECTURE</Item>
        <Item>
          <h1 className="headline">A small company network, built in a lab</h1>
        </Item>
      </Stagger>
      <LabMap hosts={hosts} connectors={connectors} travel={travel} />
    </div>
  )
}

export const lab: SlideDef = {
  id: 'lab',
  section: 'methodology',
  fragments: 0,
  notes,
  timeWindow: windowFromNotes(notes),
  Component: Lab,
}
