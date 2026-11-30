import { Item, Stagger } from '../../deck'
import { SlideDef, windowFromNotes } from '../types'

const notes = `2:10 to 2:35. Here is one rule next to its result. On the left is my Kerberoasting rule. It matches event 4769, a service ticket request, with the weak RC4 cipher, that succeeded. The three negated lines filter out normal machine-account traffic. On the right is the alert Wazuh raised when the real attack ran: rule 100201, level 12, tagged Kerberoasting.`

/* Verbatim from rules/wazuh/local_rules.xml (rule 100201); only the description and group lines are left out. */
const RULE = `<rule id="100201" level="12">
  <if_group>windows_security</if_group>
  <field name="win.system.eventID">^4769$</field>
  <field name="win.eventdata.ticketEncryptionType">^0x17$</field>
  <field name="win.eventdata.status">^0x0$</field>
  <!-- reduction: drop machine-account SPNs, krbtgt, and machine-account requestors -->
  <field name="win.eventdata.serviceName" negate="yes" type="pcre2">\\$$</field>
  <field name="win.eventdata.serviceName" negate="yes" type="pcre2">(?i)^krbtgt$</field>
  <field name="win.eventdata.targetUserName" negate="yes" type="pcre2">\\$@</field>
  <mitre>
    <id>T1558.003</id>
  </mitre>
</rule>`

const shots = __SCREENSHOTS__

function Rule() {
  return (
    <div className="content">
      <Stagger>
        <Item className="eyebrow">IMPLEMENTATION / RULE AND RESULT</Item>
        <Item>
          <h1 className="headline">
            The rule, and the <em>alert</em> it raised
          </h1>
        </Item>
        <div className="fin-rule-cols">
          <Item>
            <div className="label proof-title">rules/wazuh/local_rules.xml / rule 100201</div>
            <pre className="box fin-code mono">{RULE}</pre>
            <div className="label fin-rule-note">description and group lines omitted</div>
          </Item>
          <Item>
            <div className="label proof-title">The alert in Wazuh</div>
            <div className="box fin-shot-box">
              {shots.wazuhAlert ? (
                <img className="fin-shot" src="/screenshots/wazuh-alert.png" alt="Wazuh alert: rule.id 100201, level 12, T1558.003 Kerberoasting" />
              ) : (
                <div className="body-sm mono">rule.id 100201 / level 12 / T1558.003 Kerberoasting</div>
              )}
            </div>
            <div className="fin-shot-callout mono">
              rule.id <span className="accent">100201</span> / level 12
              <br />
              T1558.003 Kerberoasting
            </div>
          </Item>
        </div>
      </Stagger>
    </div>
  )
}

export const rule: SlideDef = {
  id: 'rule',
  section: 'implementation',
  fragments: 0,
  notes,
  timeWindow: windowFromNotes(notes),
  Component: Rule,
}
