/* Values shared by the final-presentation slides. */

/** PLACEHOLDERS: fill these in before presenting. Used on the title and thanks slides. */
export const PROFESSOR = 'Dr. Alireza Izaddoost'
export const SECTION = ''

export const PRESENTER = 'Robert Garcia'
export const COURSE = 'CSC/ITC 492 Senior Design'
export const TERM = 'Fall 2026'
export const PROJECT_TITLE = 'Detection-as-Code'

export const ACCESSED = 'accessed Nov. 30, 2026'

/** IEEE-style references. The index + 1 is the bracketed number used on the tools slide. */
export const REFS = [
  { key: 'wazuh', org: 'Wazuh, Inc.', title: 'Wazuh: The open source security platform', site: 'Wazuh', url: 'https://wazuh.com/' },
  { key: 'sigma', org: 'SigmaHQ', title: 'Sigma: Generic signature format for SIEM systems', site: 'SigmaHQ', url: 'https://sigmahq.io/' },
  { key: 'atomic', org: 'Red Canary', title: 'Atomic Red Team', site: 'Atomic Red Team', url: 'https://atomicredteam.io/' },
  { key: 'ansible', org: 'Red Hat, Inc.', title: 'Ansible documentation', site: 'Ansible', url: 'https://docs.ansible.com/' },
  { key: 'gitea', org: 'Gitea', title: 'Gitea Actions', site: 'Gitea Documentation', url: 'https://docs.gitea.com/usage/actions/overview' },
  { key: 'attack', org: 'The MITRE Corporation', title: 'MITRE ATT&CK', site: 'MITRE ATT&CK', url: 'https://attack.mitre.org/' },
] as const

export type RefKey = (typeof REFS)[number]['key']

/** "[3]" for a reference key. */
export const cite = (key: RefKey) => `[${REFS.findIndex((r) => r.key === key) + 1}]`
