# LAB_JOURNAL.md — what we did, what it means, why

This is the project's living notebook — the "dated lab journal" `docs/LEARNING_PLAN.md` (line 17)
asks for. We **add** to it every session; we don't rewrite it. It has two halves:

- **Concepts** — a glossary that grows. Every time a new term or tool shows up, it gets a
  plain-language entry here that you can re-read cold months later and still get.
- **Session log** — dated entries: the goal, what we ran, what each command actually did, what
  we saw, and what broke.

House rules for this file:
- It's **committed** — methodology is meant to be public for this portfolio.
- **No real credentials in here.** Deliberately-weak fixture passwords live in
  `secrets/lab-fixtures.md` (gitignored). This file names the accounts, never their passwords.
- Plain language first. If a piece of jargon is unavoidable, it gets a Concepts entry.

---

## Concepts (glossary — grows as we go)

### Kerberos & Active Directory

**Kerberos** — the authentication system Active Directory uses. Instead of sending your password
to every service, you prove who you are **once** to a domain controller and get time-limited
*tickets* that vouch for you. Analogy: I went to the OC fair and ordered a margarita, the workers know that people typically get more than one alcoholic beverage throughout their visit, so they gave me a wrist band after checking my ID, after that they only need to look at my wristband.

**Domain Controller (DC)** — the server that runs Active Directory: it holds the user/computer
accounts and issues the Kerberos tickets. Yours is `robslab.local` (`ROBSLAB`).

**TGT vs TGS** — two kinds of ticket. The **TGT** (Ticket-Granting Ticket) is the wristband you
get at the gate — it proves who you are. A **TGS** (Ticket-Granting Service ticket) is a per-ride
ticket you trade the wristband for, to reach one specific service. **Kerberoasting abuses the TGS
step.**

**SPN (Service Principal Name)** — a label on an account that says "this account runs service X at
location Y," e.g. `MSSQLSvc/db01.robslab.local:1433`. It's how Kerberos knows *which account's key* to encrypt a service ticket with. **Only an account that has an SPN can have a service ticket
requested for it** — so an SPN is the prerequisite for being Kerberoastable.

**KRBTGT** — the special built-in account whose secret key signs every TGT. It showed up in your
SPN search because it technically has an SPN (`kadmin/changepw`), but it is **not** a roast target:
it's not a service account with a human-set, crackable password, and requesting its ticket isn't
the attack. That's why "only `krbtgt` came back" meant "you have no real target yet."

**Kerberoasting (MITRE ATT&CK T1558.003)** — the attack, in one breath: any logged-in domain user
asks the DC for a service ticket (TGS) for an account that has an SPN. The DC hands back that ticket
**encrypted with the service account's password hash**. The attacker saves it and cracks it
**offline**, at their leisure, with no further contact with the DC — so the cracking itself is
invisible. The one catchable moment is the *request*, which the DC logs as **event 4769**.

**Encryption types — RC4 (`0x17`) vs AES (`0x12`)** — the cipher used to encrypt the ticket. RC4 is
old and weak; AES is modern and strong. Attackers *prefer* RC4 tickets because they crack far
faster offline. Legit modern AD traffic is mostly AES, so a service ticket requested with **RC4
(`0x17`)** stands out — **that contrast is the signature we detect.** Real-world vulnerable accounts
are often legacy services stuck on RC4.

**msDS-SupportedEncryptionTypes** — an AD account attribute (a bitmask) listing which Kerberos
encryption types the account accepts. We set `svc_sql`'s to `4` (RC4 only) so its tickets come back
as `0x17` — making it behave like the legacy accounts these attacks target, and guaranteeing our
detectable signature. Bit values: `1`=DES-CRC, `2`=DES-MD5, `4`=RC4, `8`=AES128, `16`=AES256.

**Ticket Encryption Type vs Session Key Encryption Type** — a 4769 reports both. The **Ticket
Encryption Type** is the cipher protecting the *service ticket itself*, using the service account's
password-derived key — that is the ciphertext an attacker cracks offline, so `0x17` here is **the**
Kerberoasting tell. The **Session Key Encryption Type** is the cipher of the session key the client
and service use to talk — related, but not the thing that gets cracked. In our live capture both were
`0x17` because `svc_sql` is RC4-only.

**Deliberately weak / roastable account** — a service account we create *on purpose* with (a) an
SPN so tickets can be requested for it, (b) a weak, crackable password, and (c) RC4 enabled. Without one, there is literally nothing to attack — you can't practice *catching* Kerberoasting if no
account is Kerberoastable. This is the "vulnerable AD" the whole project exists to detect against.
We document the account (not its password) so that later, when we build the hardening layer, there's a known weakness to reverse.

### Windows auditing & telemetry

**Audit policy** — Windows doesn't log everything by default (it would drown in noise). Audit policy
is the set of switches deciding *which* security events get written to the Security event log. **If
the switch is off, the event never exists** — you can't detect what was never recorded.

**Advanced Audit Policy / subcategories** — a finer-grained audit policy: instead of one coarse
"log account logons" switch, there are ~60 subcategories. The one called **"Kerberos Service Ticket
Operations"** controls whether 4769 (service-ticket requests) get logged.

**auditpol** — the command-line tool to read and set those subcategories.
`auditpol /set /subcategory:"Kerberos Service Ticket Operations" /success:enable` flipped the exact
switch that makes the DC record a **4769** every time someone successfully requests a service ticket.
Before: `No Auditing` (zero 4769s ever written). After: `Success`. **This is the switch that turns
your telemetry on** — without it the attack happens silently and there's nothing for Wazuh to catch.

**Event ID 4769** — the Windows Security-log event "A Kerberos service ticket was requested." One is
written per TGS request. Key fields: the **service/SPN** requested, the **account** that asked, and
the **ticket encryption type** (our `0x17` tell). This single event is the detection surface for
Kerberoasting.

**Wazuh: agent → manager → indexer** — three roles. The **agent** runs on each monitored host (your
DC) and ships its logs. The **manager** receives them and runs detection rules against them. The
**indexer** stores them and makes them searchable — that's where you go to hunt for your 4769. Your
VM 105 runs all three (all-in-one).

### Writing Wazuh detection rules

**Where rules live** — Wazuh ships thousands of built-in rules in `/var/ossec/ruleset/rules/` (the
Windows-security ones are what fired only rule `60106` on our roast). **Never edit those** — an
update overwrites them. Your own rules go in one file you own: `/var/ossec/etc/rules/local_rules.xml`.
That's where our Kerberoasting rule will live.

**Decoders vs rules** — two stages. A **decoder** parses a raw log into named fields (the
`windows_eventchannel` decoder is what turns the DC's raw XML event into the `data.win.system.*` /
`data.win.eventdata.*` fields you saw in the indexer). A **rule** then evaluates those fields and
decides whether to alert. Decoders extract; rules judge. We already have decoded fields, so we're
writing a rule, not a decoder.

**Rule id (a.k.a. "SID")** — every rule has a unique number. Wazuh reserves `0–99999` for its own
ruleset; **your custom rules must use `id` ≥ 100000** (100000–120000 is the user range). Reuse an
existing id and the manager refuses to load. ⚠️ **Naming trap:** a Wazuh "SID" = *rule signature id*
(e.g. `100100`). It is **not** the Windows **SID** (`S-1-5-21-…` security identifier) you saw in the
4769's `serviceSid`. Same three letters, completely different things.

**level** — the alert severity, `0–16` on Wazuh's own scale. `0` = matched but *don't* alert (used to
silence noise); `2–4` = low/info; `5–9` = notable; `10–12` = likely attack; `13–16` = critical. The
manager only logs/indexes alerts at or above its threshold (default `3`), so level decides both
*whether* your alert surfaces and *how loud* it is. A real Kerberoast wants ~`10–12`.

**if_sid / if_group — the rule tree** — Wazuh rules form a hierarchy. `<if_sid>N</if_sid>` means "only
test this rule if rule `N` already matched this event"; `<if_group>windows_security</if_group>` means
"only if some rule tagged `windows_security` matched." You chain your specific rule onto a broad
parent so (a) it only runs on relevant events and (b) it inherits context. This is performance *and*
correctness — the manager tests thousands of rules per event, and the tree prunes everything
irrelevant before your rule is considered. For a Windows-security event, chaining off the group
`windows_security` is the robust choice; find the exact base SID on *your* manager rather than
trusting a blog (trace the parent of rule `60106`, the one that fired on our capture).

**`<group name="…">`** — wraps one or more rules and tags them with comma-separated group names
(trailing comma is a Wazuh convention: `name="windows,kerberoasting,"`). Groups organize rules and are
what `if_group` matches on.

**`<field name="…">regex</field>` — the actual matching** — each `<field>` tests one decoded field,
and **the value is a regular expression, not exact-equals.** Multiple `<field>` lines in one rule are
**AND**ed together. `negate="yes"` inverts a single field (that's our machine-account exclusion). Two
gotchas: (1) in the rule you **drop the `data.` prefix** — the indexer shows
`data.win.eventdata.serviceName`, but the rule writes `win.eventdata.serviceName`. (2) Wazuh's
**default regex engine is OS_Regex (its own dialect), not PCRE** — anchoring and escaping differ; add
`type="pcre2"` to a `<field>` to use familiar PCRE instead. This is exactly why matching `0x17` and
"ends in `$`" needs care.

**Testing — `wazuh-logtest` / the logtest API (:55000)** — feed a raw event in and it reports which
rule fired, at what level, and how the fields decoded. This is the deterministic unit test for a rule:
confirm it fires on the real 4769 (and *stays quiet* on noise) before trusting it. Separately,
`wazuh-analysisd -t` validates that the whole ruleset still parses — run it before every reload so a
broken rule never loads.

### Tools & commands seen so far

**setspn** — view/add/remove SPNs on accounts. `setspn -A MSSQLSvc/db01.robslab.local:1433 svc_sql`
attached that service label to `svc_sql` — which is what *makes it roastable* (something can now
request a service ticket for it). `setspn -L svc_sql` lists an account's SPNs. The host in the SPN
(`db01`) does **not** have to exist; only the label on the account matters.

**klist** — shows the Kerberos tickets currently cached on your machine. After firing the attack,
`klist` should list a ticket for `MSSQLSvc/db01.robslab.local` — proof the request went through, and
the very same request the DC logged as 4769.

**New-ADUser / Set-ADUser / Get-ADUser** — PowerShell cmdlets to create, modify, and read AD
accounts. We used them to create `svc_sql`, set it to RC4-only, and verify the result.

---

## Session log

### 2026-08-24 — Step 1: "See it before you detect it" (Kerberoasting)

**Goal:** fire Kerberoasting once, by hand, and capture the *real* Windows 4769 event in Wazuh —
before writing any detection. You can't write a rule for an event you've never looked at.

**Starting state (from our checks on the DC):**
- Domain `robslab.local` (`ROBSLAB`) is up. ✓
- Wazuh is Active and receiving. ✓
- **No roast target** — the only account with an SPN was `krbtgt` (built-in, not roastable). ✗
- **Kerberos ticket auditing = `No Auditing`** — the DC was emitting **zero** 4769 events. ✗

Two gaps to close before the attack is even observable: turn auditing on, and build a target.

**Prep 1 — turned the telemetry on** `# on: dc`
```powershell
auditpol /set /subcategory:"Kerberos Service Ticket Operations" /success:enable
auditpol /get /subcategory:"Kerberos Service Ticket Operations"   # want: Success
```
- *What it did:* flipped the audit subcategory that makes the DC write a 4769 for every service-
  ticket request. (see Concepts: auditpol, Event ID 4769)
- *Why:* with it off, Kerberoasting happens silently — no event, nothing for Wazuh to catch. This is
  the single most important gate in Step 1.
- *Caveat noted:* Group Policy can re-assert audit settings on refresh; since ours showed "No
  Auditing," GPO isn't enforcing it, so the setting sticks. We'll make it durable in the Default
  Domain Controllers Policy later.

**Prep 2 — built the deliberately weak roast target** `# on: dc`
```powershell
New-ADUser -Name "svc_sql" -SamAccountName "svc_sql" `
  -AccountPassword (ConvertTo-SecureString "<weak-pw see secrets/lab-fixtures.md>" -AsPlainText -Force) `
  -Enabled $true -PasswordNeverExpires $true
setspn -A MSSQLSvc/db01.robslab.local:1433 svc_sql
Set-ADUser svc_sql -Replace @{'msDS-SupportedEncryptionTypes'=4}   # RC4 only -> 0x17 tickets
```
- *What each line did:*
  - `New-ADUser` — created the service account `svc_sql` with a deliberately weak password.
  - `setspn -A` — attached the SPN, which is what makes the account *Kerberoastable*. (see Concepts:
    setspn, SPN)
  - `Set-ADUser ... msDS-SupportedEncryptionTypes=4` — forced the account onto RC4 so its tickets
    come back as `0x17`, the classic tell. (see Concepts: RC4 vs AES, msDS-SupportedEncryptionTypes)
- *Why:* you can't practice catching an attack if nothing is attackable. This account is the
  "vulnerable AD." (see Concepts: deliberately weak / roastable account)
- *Credentials:* recorded in `secrets/lab-fixtures.md` (gitignored), not here.

**Gotcha — the RC4 line failed the first time.** Running it as
`Set-ADUser svc_sql -Replace @{'msds-supportedencryptiontype'=4}` returned
*"The specified directory service attribute or value does not exist."* Cause: a one-character
typo — the attribute is `msDS-SupportedEncryptionTypes` (plural **Types**); I'd dropped the
trailing `s`. AD resolves attributes by exact name, so a misspelled attribute reads as
"doesn't exist," not "bad value." Fix: add the `s`. (Case doesn't matter; spelling does.)

**Next (pending your verification):** confirm `auditpol` shows `Success` and `setspn -L svc_sql`
shows the SPN, then fire the request (`KerberosRequestorSecurityToken` + `klist`) and hunt the 4769
in Wazuh (`data.win.system.eventID:4769`, `serviceName: svc_sql`, `ticketEncryptionType: 0x17`).
Save that raw event — it's the artifact Step 1 produces.

**What I should be able to explain after this step:** why RC4 is the tell; what turns a normal
account into a roastable one; and why "see the event first" beats copying a rule off the internet.

**Result — 2026-08-26: captured the real event. Step 1 done.**
Fired the roast on the DC (`KerberosRequestorSecurityToken` for `MSSQLSvc/db01.robslab.local:1433`)
and pulled the matching 4769 out of Wazuh. Confirmations:
- `serviceName: svc_sql` — the right target. (My first look was a `DC01$` event — background noise;
  a DC emits 4769s constantly, so the job is finding the one needle.)
- `ticketEncryptionType: 0x17` (RC4) — the tell. And `serviceSupportedEncryptionTypes: 0x4 (RC4)`
  proves the `msDS-SupportedEncryptionTypes=4` setting took.
- `status: 0x0` (success); requestor `Administrator@ROBSLAB.LOCAL`; client advertised AES but got RC4
  because the account is RC4-only.
- Raw event saved at `tests/samples/4769_kerberoast.live-capture.md`.

**Big finding (why this project exists):** the only rule that fired was **60106 "Windows Logon
Success"** (level 3, T1078 Valid Accounts). Out of the box Wazuh saw the attack as a benign login and
did **not** detect Kerberoasting. Closing that gap is Step 2 — write the detection.

**Gotcha — roasted the wrong SPN (workstation re-fire, 2026-08-26).** From the workstation I
requested `MSSQLSvc/dc01.robslab.local:1433` — `dc01`, the *DC's* hostname — instead of the
registered target `MSSQLSvc/db01.robslab.local:1433` (`db01`, svc_sql's SPN). The request still
**succeeded** (a token came back) because `dc01` resolved to the DC's computer account `DC01$`, so
the 4769 that landed showed `serviceName: DC01$` (AES `0x12`), not `svc_sql` — and my
`serviceName:svc_sql` filter showed nothing. Lessons: (1) the SPN you request decides *which* account
you roast; a wrong host silently gives you the machine account (uncrackable AES), not your target.
(2) The 4769 is logged on the **DC** (the KDC), so the workstation needs no Wazuh agent or audit
policy for this — enabling `auditpol` on the workstation does nothing for it. Fix: re-fire with the
exact `db01` SPN (verify with `setspn -L svc_sql`).

**Gotcha — must be a *domain* user to roast (2026-08-27).** Re-fired with the correct `db01` SPN but
got *"The NetworkCredentials provided were unable to create a Kerberos credential"* and `klist` showed
**0 tickets**. Cause: `whoami` read `it-rgarcia\administrator` — I was logged in as the workstation's
**local** Administrator, not a domain account. A local account never does a domain logon, so it has no
**TGT**; with no TGT you can't request *any* service ticket, so the roast can't even begin. Lesson:
Kerberoasting requires a domain-authenticated principal (a TGT in `klist`). Fix: log in as
`ROBSLAB\<user>` (verify `whoami` shows `robslab\...` and `klist` shows a `krbtgt` TGT), then re-fire.

**Off-ramp — workstation re-fire blocked by broken machine trust (2026-08-27).** Logged in as
`robslab\robert.garcia` (over SSH) with a valid TGT, but the roast still failed — both the .NET
requestor and native `klist get`. `klist get` gave the decisive error **`0xC000018B`**: *"The SAM
database on the Windows Server does not have a computer account for this workstation trust
relationship."* The workstation's machine account is missing/stale — host is `IT-RGARCIA` but the
profile is `Administrator.FINANCE-RGARCIA`, so it was almost certainly **renamed without a clean
rejoin** (no `IT-RGARCIA$` account in AD). Key insight: a *user* still gets a TGT (password AS-REQ
doesn't need machine trust), but *service-ticket* ops go through the machine's Kerberos provider and
fail when the machine itself is untrusted — hence a valid TGT that still can't roast. Decision: the
workstation re-fire was always optional and we have a clean DC capture, so we proceed to **Step 2**.
Trust repair deferred (rejoin: `Add-Computer -DomainName robslab.local -Credential ... -Force
-Restart`, then clean up the stale computer account on the DC).

### 2026-08-30 — Step 2: write the detection by hand, catch the live roast

**Goal:** write a Kerberoasting rule *from the captured event* (not copied), deploy it, and confirm it
fires on a fresh live roast. This is the **detection half of the closed loop.**

**Result — DONE.** A fresh roast now classifies as **`rule.id 100100`, `level 12`,
"Kerberoasting…", `mitre.tactic: Credential Access`, `technique: Kerberoasting`, `T1558.003`** — where
the *first* capture (2026-08-26) had been the generic level-3 `60106 "Windows Logon Success."` Same
attack, same telemetry; the only difference is our rule. **That contrast is the whole project.**

**What we built (reasoned from the 4769 fields, step by step — see the chat coaching):**
- **Sigma** — `selection`: `EventID 4769` + `TicketEncryptionType 0x17` + `Status 0x0`; `filter`:
  `ServiceName|endswith '$'` (exclude machine accounts); `condition: selection and not filter`.
- **Wazuh XML** (in `/var/ossec/etc/rules/local_rules.xml`):
```xml
<group name="windows,kerberoasting,">
  <rule id="100100" level="12">
    <if_group>windows_security</if_group>
    <field name="win.system.eventID">^4769$</field>
    <field name="win.eventdata.ticketEncryptionType">^0x17$</field>
    <field name="win.eventdata.status">^0x0$</field>
    <field name="win.eventdata.serviceName" negate="yes" type="pcre2">\$$</field>
    <description>Kerberoasting: RC4 (0x17) service ticket requested for a service account - T1558.003</description>
    <mitre>
      <id>T1558.003</id>
    </mitre>
  </rule>
</group>
```

**Deploy (by hand, no Ansible yet):** back up + edit `local_rules.xml` → validate with
`sudo /var/ossec/bin/wazuh-analysisd -t` (clean) → `sudo systemctl restart wazuh-manager`. Then
confirmed `auditpol` still `Success`, `klist purge`, re-fired the roast, and checked Discover for
`rule.id:100100`. (See Concepts: *Writing Wazuh detection rules*.)

**Traps caught along the way (report + interview gold — every one was a real mistake we fixed):**
- **contains vs endswith** — `contains '$'` over-excludes: a legit account named `svc$x` would be
  suppressed, so a real roast of it would go undetected = a false *negative* (the worst kind).
  `endswith '$'` is the correct machine-account reduction.
- **ticket vs session-key encryption type** — the rule must match the **Ticket** Encryption Type (the
  crackable tell), not the Session Key type. First XML draft grabbed the wrong one; both were `0x17`
  here so it would have "worked" by luck — wrong signature, right answer, still a bug.
- **OS_Regex vs PCRE2** — a literal `$` is unreliable in Wazuh's default OS_Regex. Without
  `type="pcre2"` the `\$$` match no-ops, and `negate="yes"` over a never-matching field is *always
  true* → the machine-account filter silently does nothing. `type="pcre2"` makes `\$$`
  (escaped-dollar + end-anchor) behave.
- **anchoring** — `^4769$`, not `4769`, so it can't also match `47690`.
- **drop the `data.` prefix** — the indexer shows `data.win.eventdata.X`; the *rule* writes
  `win.eventdata.X`.
- **the `pcr2` typo** — one dropped letter (`pcr2` → `pcre2`); `wazuh-analysisd -t` is exactly what
  catches it before a bad reload. Same lesson as the `msDS` typo in Step 1: spelling, not meaning.
- **Wazuh SID ≠ Windows SID** — the rule `id` (`100100`) has nothing to do with the `S-1-5-21-…`
  security identifier in the event.
- **no retroactive re-classification** — Wazuh tags events *as they arrive*; the old 60106 capture
  stays 60106 forever. You must fire a **fresh** roast after deploying to see the new rule fire.
- **Kerberos caching** — `klist purge` before re-firing, or a cached ticket means no new KDC request
  and therefore no new 4769.

**Bonus artifact:** the alert's **`full_log`** field is the raw `{"win":{…}}` event — exactly the input
`wazuh-logtest` consumes. That's our repeatable **unit-test fixture**: we can test rule tweaks against
it without re-firing the attack. (LEARNING_PLAN's two-tier test: this is the `/logtest` unit side; the
Discover confirmation above is the indexer integration side.)

**What I can now explain (Phase 4 "done when"):** every field and every reduction in *my* rule, why RC4
is the tell, why the machine-account exclusion needs `endswith`+`pcre2`, and why the same event went
from "benign login" to "Kerberoasting." ✓

### 2026-09-02 — Step 2b: deploy live, and the structure that wouldn't fire

**Goal:** deploy the rule to the live manager and confirm a real roast fires it — the *integration*
half of the two-tier test.

**Result — WORKING, after a real fight.** A live roast now fires **`rule.id 100201` (level 12)**. But
getting there exposed a genuine flaw in the pre-authored design.

**The bug: the reference's `parent/child + <decoded_as>` structure does NOT fire on this manager.**
The reference (and my first canonical version) used a level-0 "sighting" parent
(`<decoded_as>windows_eventchannel</decoded_as>`, id `100200`) + a level-12 child
(`<if_sid>100200</if_sid>`, id `100201`). Deployed live, a real roast kept matching the **generic base
rule `60106` "Windows Logon Success" (level 3)** instead of `100201` — the custom rule never won.
Swapping the parent's `<decoded_as>` for `<if_group>windows_security</if_group>` did **not** fix it;
the parent/child split itself was the problem.

**The fix: a SINGLE rule chained via `<if_group>windows_security</if_group>`** — exactly the shape of
the first working version (old id `100100`). It fires `100201` at level 12, verified against a live
roast. Collapsing the parent/child back into one rule was the whole fix.

**Why this matters (the thesis, proven the hard way):** the pre-authored layer *passed every offline
test* (`pytest ci/test_offline.py` = 30 green) yet **did not fire live.** The offline model checks
whether fields match; it does not model how a custom rule competes with the base ruleset. Per the
README the detection layer was authored but never live-tested — so this flaw sat undiscovered until the
integration test. **This is exactly why the two-tier test exists: offline green is necessary, not
sufficient.** (Custom rules generally must chain onto the base ruleset via `if_sid`/`if_group` to
override it — a known Wazuh behaviour, not a novel discovery, but a real gap in *this* repo.)

**Debugging trail (for the report):**
- The roast *was* being logged (4769 present, `auditpol` still `Success`) — it just matched `60106`,
  not `100201`. Telemetry fine; rule not winning.
- `wazuh-logtest` on a hand-pasted JSON event decoded via the generic **`json`** decoder, not
  **`windows_eventchannel`** — a logtest artifact (pasted JSON ≠ agent-delivered eventchannel). Don't
  trust hand-fed logtest for eventchannel `decoded_as` behaviour.
- Decisive evidence was the **control experiment**: v1 (single rule + `if_group`) fired; v2
  (parent/child) did not — *same fields*, so the structure was the only variable.
- Fastest live confirmation: `tail -f /var/ossec/logs/alerts/alerts.log` while firing — the alert and
  its `rule.id` appear the instant the event lands, with no Discover/time-range/index noise.

**Also relearned:** the `4769` audit subcategory ("Kerberos Service Ticket Operations") is separate
from Logon/Logoff — seeing `4624`/`4634` but no `4769` means the Kerberos switch flipped off
(GPO/reboot). And `klist` (list) ≠ `klist purge`; only **purge** forces a fresh KDC request → a new
`4769`.

**Canonical rule is now the single-rule design** in `rules/wazuh/local_rules.xml`; the pre-authored
parent/child version is preserved (as the non-firing answer key) in `reference/`. Offline suite still
30/30 green. **Step 2 — detection engineering + live verification — is DONE.**

### 2026-10-05 — Repo cleanup: make the repo match what's actually built

**Goal:** stop getting lost in the repo. A lot of it was pre-generated scaffolding (AS-REP, DCSync,
PtH, heatmap) that hadn't been worked through yet, mixed in with the Kerberoasting work that had.

**What we did** `# on: windows clone`
- Branch `cleanup`: moved everything not yet built into `_later/` (see `_later/README.md` for what
  each piece is and how to bring it back). Nothing deleted — `git mv` keeps history.
- Trimmed `tests/samples/manifest.json` to the one live-verified case (kerberoasting); the other three
  cases are parked in `_later/tests/samples/manifest.parked.json`.
- Three negative tests that loaded the parked samples moved to `_later/ci/parked_negative_tests.py`.
  Offline suite: **12/12 green** (was 30 — fewer cases, not fewer checks per case).
- The CI `heatmap` job is commented out until `heatmap/` comes back.
- Merged to `main` (`e6ee52b`). Note: the 09-02 entry's `reference/` is now `_later/reference/`.

**Playbook check** `# on: netAdmin`
- `ansible-playbook --syntax-check deploy-rule.yml` — parses the YAML without touching any host.
  Passed. The warnings were all one cause: no `inventory.ini` next to `ansible.cfg`.
- `inventory.ini` is gitignored on purpose (real IPs + SSH user), so a fresh clone never has it.
  Moved it into `ansible/` — `ansible.cfg`'s `inventory = inventory.ini` is resolved relative to the
  cfg's own directory, and Ansible only reads an `ansible.cfg` in the directory you run from.

**Git topology, written down because it caused confusion:**
- Windows clone → `origin` (GitHub) only.
- netAdmin clone `~/SeniorProject` → `origin` (GitHub) **and** `gitea` (`localhost:3000`). This is the
  hub: pull from GitHub, push to Gitea. **A push to Gitea is what triggers CI.**
- netAdmin's DNS is intermittent — `Could not resolve hostname ssh.github.com` broke a pull.

### 2026-10-07 — Phase 6: first CI runs, and `validate` goes GREEN

**Goal:** get the cheapest CI job — `validate` (Sigma lint + offline tests, Linux runner, no lab) —
green in Gitea.

**Housekeeping first** `# on: netAdmin`
- **Reset the runner registration token** (Site Administration → Actions → Runners → Create new
  Runner → Reset). It had been pasted into chat twice. Resetting does **not** break the registered
  runner: the registration token is a one-time join code; after registering, the runner authenticates
  with its own runner token stored in `~/.runner/.runner`.
- **Forgot the Gitadmin password** — reset from the CLI:
  `sudo -u git gitea admin user change-password --username Gitadmin --password ... --config
  /etc/gitea/app.ini --work-path /var/lib/gitea`. Runs as `git` (not root) so it doesn't leave
  root-owned files in Gitea's data dir; it can read `app.ini` because that file is `640 root:git`.
- **Gotcha:** `git push` then failed with `remote: Update your password`. The CLI reset sets a
  *must-change-password* flag, and Gitea refuses git-over-HTTP until it's cleared (log in on the web
  and change it, or re-run with `--must-change-password=false`).

**First runs — three failures, each one layer deeper** (the runner is `linux:host` = host mode: jobs
run directly on netAdmin, so every tool a job uses must be installed there)
1. `actions/checkout@v4` → **`Cannot find: node in PATH`.** Checkout is a JavaScript action; in host
   mode there's no container bringing Node along. Fix: `sudo apt install nodejs`.
2. `Install tooling` → **`/usr/bin/python: No module named pip`.** Ubuntu ships pip separately, and
   newer Ubuntu also blocks system-wide `pip install` (PEP 668, "externally-managed-environment").
   Fix: `sudo apt install python3-venv`, and the step now builds a venv:
   ```yaml
   python3 -m venv .venv
   .venv/bin/pip install --upgrade pip
   .venv/bin/pip install -r ci/requirements.txt
   .venv/bin/pip install sigma-cli pysigma-validators-sigmahq
   echo "$PWD/.venv/bin" >> "$GITHUB_PATH"
   ```
   *Why the last line:* every `run:` step is a fresh shell, so `source activate` wouldn't survive to the
   next step. Appending to `$GITHUB_PATH` puts `.venv/bin` on PATH for all later steps, so `sigma` and
   `pytest` resolve to the venv's copies.
3. Checkout again → **`lookup github.com on 127.0.0.53:53 ... i/o timeout`.** netAdmin's DNS
   (systemd-resolved) dropped out again; the runner re-fetches `actions/checkout` from GitHub every run.

**Result — `validate` GREEN.** First successful CI run: push → Gitea → runner → lint → 12 tests → pass.

**Known limitation (for the report):** the lab is meant to be isolated, but `validate` needs the
internet twice — `actions/checkout` from GitHub and packages from PyPI. Future fix: mirror
`actions/checkout` into Gitea and cache the Python packages.

### 2026-10-12 — Fire the real Atomic Red Team test: the stock test misses, test #5 hits

**Goal:** atomics had never actually run in this lab (the 08-30 roast was a hand-rolled .NET call).
Before CI fires one automatically, fire it by hand and confirm rule `100201`.

**Prep** `# on: dc, workstation`
- **Audit policy moved to GPO.** The DC's Kerberos auditing was a hand-run `auditpol`, which had
  flipped off once before (09-02). Now set in **Default Domain Controllers Policy → Advanced Audit
  Policy**: Kerberos Service Ticket Operations (4769), Kerberos Authentication Service (4768),
  Directory Service Access (4662), Logon (4624) — all Success — plus *"Audit: Force audit policy
  subcategory settings"* = Enabled. *Catch:* once a GPO defines any advanced subcategory it
  **replaces** the local audit config, so everything needed later is in the GPO now.
  The workstation needs **no** auditing for Kerberoasting — the 4769 is written by the DC (the KDC).
- Installed Atomic Red Team on `IT-RGARCIA` (`C:\AtomicRedTeam`); fired as `robslab\robert.garcia`.

**Attempt 1 — test #4 "Request A Single Ticket via PowerShell": no alert, and that's correct.**
`-ShowDetails` shows the SPN it requests:
```powershell
$ComputerFQDN = $env:LogonServer.trimStart('\') + "." + $env:UserDnsDomain
New-Object System.IdentityModel.Tokens.KerberosRequestorSecurityToken -ArgumentList "HTTP/$ComputerFQDN"
```
`$env:LogonServer` is the DC, so this asks for `HTTP/DC01.robslab.local` → a ticket for the **DC's
machine account `DC01$`**, AES `0x12`. The rule deliberately ignores machine accounts and only matches
RC4 `0x17`, so it stays quiet — correctly. Test #4 has no input arguments, so it can't be pointed at
`svc_sql`. **`manifest.json` pinned CI to this test — it could never have passed.**

**Detours (for the report):**
- `Found 0 atomic tests applicable` — typo, `T1550.003` (Pass the Ticket) instead of `T1558.003`.
- Dashboard query `ticketEncryptionType: 17` found nothing — the field is the **string** `"0x17"`.
- The first 4769s found were **the DC's own background traffic**, not the attack: `targetUserName:
  DC01$`, `ipAddress: ::1`, service `DC01$`/`krbtgt`. The stock rule labels every one of them `60106`
  "Windows Logon Success" (`firedtimes` ~100) — the noise this project's rule exists to cut through.
- Wazuh logged the investigation itself: the `sudo grep` on `alerts.json` raised rule `5402`
  "Successful sudo to ROOT".

**Attempt 2 — test #5 "Request All Tickets via PowerShell": DETECTED.**
Test #5 runs `setspn -T $env:USERDNSDOMAIN -Q */*` and requests a ticket for **every** SPN in the domain.
```powershell
klist purge
Invoke-AtomicTest T1558.003 -TestNumbers 5
```
Result — **`rule.id 100201`, level 12**, "Kerberoasting: RC4-HMAC service ticket requested for SPN
svc_sql by robert.garcia@ROBSLAB.LOCAL", MITRE T1558.003 / Credential Access:
- `serviceName: svc_sql`, `ticketEncryptionType: 0x17`, `serviceSupportedEncryptionTypes: 0x4 (RC4)`
- requester `robert.garcia@ROBSLAB.LOCAL` from `10.20.0.101` (workstation subnet; DC is `10.10.0.100`)
- **`firedtimes: 1`** — the test requested tickets for every SPN, and the rule fired **once**, on the
  only roastable one. Detects the real target, ignores the machine-account noise in the same burst.

**Takeaway:** the stock ART Kerberoasting test (#4) does not exercise a correctly tuned detection —
validate the *attack tooling*, not just the rule. Kerberoasting is now proven against a standard
attack tool, not just a hand-rolled request.

**To do:** switch the manifest's kerberoasting atomic from `[4]` to `[5]`; register the Windows
runner on `IT-RGARCIA` (label `windows`); add Gitea secrets/vars; run `detect` end to end.

### 2026-10-12 (cont.) – 10-14 — Windows runner up; `detect` reaches the manager; unit test blocked on the decoder

**Goal:** get the `detect` job (runs on the Windows workstation) running end to end in CI.

**Done:**
- **Manifest pinned to ART test 5** (`fb8b726`).
- **Windows runner registered** `# on: workstation` — downloaded act_runner 0.2.11 (windows-amd64) to
  `C:\act_runner\act_runner.exe`, registered `--name it-rgarcia --labels windows:host` against Gitea
  at `http://10.60.0.100:3000`, running with `.\act_runner.exe daemon` in a console as
  `robslab\robert.garcia`. Gitea picks up `detect` jobs: checkout, Node, Git, Python, pwsh all OK.
- **Why a console, not a Windows service:** a service runs as LocalSystem, so the atomic would request
  tickets as `IT-RGARCIA$@ROBSLAB.LOCAL` — and rule `100201` drops requesters ending in `$@` (it's
  there to cut machine-account noise). **Limitation for the report:** roasting from a SYSTEM shell
  (machine account), or from a user account deliberately named like `backup$`, is not detected.
- **First `detect` run:** `[FATAL] No manager password set`. The API user is `wazuh-wui` (password
  from the dashboard's `wazuh.yml` / `wazuh-install-files.tar`) — *not* the dashboard login, which is
  the indexer `admin`. Added to Gitea repo Settings → Actions → Secrets/Variables. After that the
  logtest session initializes, so the manager API credentials work.
- **Found:** the Wazuh indexer only listens on `127.0.0.1:9200` (secure default), so the workstation
  can't reach it for the integration test. Plan: `network.host: ["127.0.0.1", "<wazuh-ip>"]` in
  `/etc/wazuh-indexer/opensearch.yml`, firewall 9200 open **only** to `10.20.0.101`, check with
  `Test-NetConnection` from the workstation. **Status: not confirmed done.**

**The blocker — unit test fails with the wrong decoder.**
```
[FAIL]  kerberoasting    expected rule.id 100201, got 1002
           decoder: json
           matched: Unknown problem somewhere in the system. groups=['syslog', 'errors']
```
(The `decoder:` / `matched:` lines were added to `ci/logtest_unit.py` in `fb8b726` to see this.)
**Why it fails:** `/logtest` decoded the sample with the generic **`json`** decoder, not
**`windows_eventchannel`** (which the live alerts show). Only events from the eventchannel decoder go
through the base Windows rules that add the `windows_security` group, and `100201` hangs off
`if_group windows_security` — so it's never even evaluated. `1002` fires on the word "Failure" in the
message text. **The rule is fine** (it fired live on 10-12); the problem is how the unit test hands the
event to logtest. Same artifact the 09-02 entry warned about.

**Experiment (10-14)** `# on: wazuh manager (splunk), via ssh from netAdmin` — sent the sample to
`/logtest` with each `log_format`:
```
== windows_eventchannel decoder: json rule: 1002
== eventchannel decoder: json rule: 1002
== json decoder: json rule: 1002
```
**Proven: `/logtest` cannot run a pasted Windows event through `windows_eventchannel`, whatever
`log_format` is sent.** A real agent marks its events as eventchannel on the way in; a pasted event
has no such marker, so the generic `json` decoder claims it. Logtest can unit-test syslog-style
rules, but **not** rules chained on the Windows decoder, which is all of this project's rules.
(The 09-02 suspicion, now confirmed three ways.)

*Detours:* netAdmin → `10.50.0.110:55000` **times out** (inter-subnet firewall; left closed — CI only
needs the workstation to reach it). Ran the test on the manager itself against `127.0.0.1:55000`.
An empty `$TOKEN` (length 0) meant "no connection", not "wrong password" — a wrong password
still returns a JSON error.

**Decision: the CI unit step becomes a pre-flight check.** New `ci/rule_loaded.py` asks the manager
`GET /rules?rule_ids=100201` and fails the build if the rule isn't loaded (never deployed, or the XML
failed to parse). It proves the manager is reachable, the CI credentials work, and the rule is live —
fast, before firing anything. It does **not** prove the rule matches; the live atomic plus the indexer
search (`confirm_alert.py`) is the only real proof for Windows rules. `detect` and the `deploy` job's
post-deploy check both use it now. `logtest_unit.py` stays in the repo but is out of CI.
**For the report:** the planned "unit tier" (`/logtest`) turned out impossible for eventchannel rules.
That's a tooling limitation found by testing, and it makes the integration test the real gate.

**Getting `detect` through on the Windows runner (10-14):**
- `detect` sat on **Waiting** — the runner is a console process, and its window had been closed.
  Restarted `.\act_runner.exe daemon`. (A real deployment would make it a service under a domain
  user, not LocalSystem; see the machine-account note above.)
- `Cannot find: pwsh in PATH` — the steps use `shell: pwsh` (PowerShell 7); Windows only ships
  5.1 (`powershell.exe`). Installed PowerShell 7, restarted the runner in a new window to pick up PATH.
- `The required module 'powershell-yaml' is not loaded` — ART's dependency was installed for 5.1's
  per-user module folder, which pwsh 7 doesn't search. Fix: `Install-Module powershell-yaml -Scope
  AllUsers` from an admin pwsh (→ `C:\Program Files\PowerShell\Modules`), and start the runner from
  pwsh rather than 5.1 so it inherits pwsh's module path.
- After that the run reached **`deploy`**, which only runs once `detect` passes →
  **`detect` appears GREEN: pre-flight, live atomic, and indexer confirmation of `100201`.**
  *(To confirm: read the integration step's final line in the run log.)*

**`deploy` job — first ever run, four problems:**
`ERROR! Invalid vault password was provided from file .../ansible/.vault_pass`. Nothing in the repo
is vaulted, and the `ANSIBLE_VAULT_PASS` secret was never set, so an empty password file was passed.
Reading the job turned up three more: `ansible.cfg` isn't read when running from the repo root (so
`remote_user`/key/become were ignored), the post-deploy `pip install` would hit PEP 668 on the host,
and `ANSIBLE_INVENTORY` (the inventory secret) probably isn't set. Fixed the first three in `detect.yml`
(dropped vault, `ANSIBLE_CONFIG=ansible/ansible.cfg`, venv).

**MILESTONE — `detect` GREEN in CI (run on `a618d08`, 2026-10-14):** pre-flight passed, the atomic
fired on `IT-RGARCIA`, and `confirm_alert.py` printed
`[PASS] Found 1 alert(s) for rule.id=100201 / T1558.003. Most recent 2026-10-14T20:31:36.511+0000:
Kerberoasting: RC4-HMAC service ticket requested for SPN svc_sql by robert.garcia@ROBSLAB.LOCAL`.
**A push now fires a real Kerberoasting attack and the build only passes if Wazuh caught it.**
Midterm target met.

`deploy` (same run) then **hung 8+ minutes** on the first task, `Copy local_rules.xml to the manager`
— Ansible waiting on a prompt CI can't answer (SSH key passphrase, or sudo password for `become`).
Cancelled. Test: `ssh -i ~/.ssh/ansible_ed25519 -o BatchMode=yes robert@10.50.0.110 'sudo -n true'`
→ `Permission denied (publickey,password)`. `ssh -v` showed the manager accepts only the personal
key `id_ed25519`; the dedicated `ansible_ed25519` key (set in `ansible.cfg`) was never authorized
there, so SSH fell back to a password prompt and Ansible waited forever. Fix: `ssh-copy-id -i
~/.ssh/ansible_ed25519.pub robert@10.50.0.110` (keep a separate automation key; don't reuse the
personal one). Also made CI fail fast instead of hang: `ANSIBLE_SSH_ARGS=-o BatchMode=yes` and
`timeout-minutes: 10` on the deploy step.

**Pick up here:**
1. Find which prompt `deploy` hangs on (the BatchMode test above) and fix it without weakening more
   than needed.
2. (`ANSIBLE_INVENTORY` secret is set — the play started.) If it's sudo: decide between a vaulted
   `ansible_become_password` and a limited NOPASSWD sudo rule for the deploy user. Then `deploy` green.

**Still denied after `ssh-copy-id` ("keys already exist").** The public key *was* on the manager;
`ssh-keygen -y -P "" -f ~/.ssh/ansible_ed25519` → `incorrect passphrase supplied` — **the Ansible key
has a passphrase**, which CI can't type (BatchMode skips the key → denied). Decision: a **separate CI
deploy key** `~/.ssh/ci_deploy_ed25519` (no passphrase), authorized on the manager with
`from="10.60.0.100"` so it only works from netAdmin; the personal `ansible_ed25519` keeps its
passphrase for manual runs. CI selects it via `ANSIBLE_PRIVATE_KEY_FILE` in the deploy step.
**For the report:** unattended automation needs an unattended credential — compensate for the
missing passphrase by scoping it (source IP, one user, file perms 600, one purpose).

**Next blocker: `sudo: a password is required`** (CI key logs in fine). Learned: a "narrow" NOPASSWD
sudo rule doesn't work with Ansible — `become` runs `sudo /bin/sh -c '... python3 /tmp/<module>'`,
so the rule must allow a shell/Python, i.e. full root anyway. Real choice was whether that root still
needs a secret. **Decision: Ansible Vault.** `ansible_become_password` encrypted (AES256) in
`ansible/group_vars/wazuh_manager/vault.yml` (committed — it's ciphertext); the vault password is a
random 32-byte string in `~/.ansible_vault_pass` (mode 600) on netAdmin, next to the SSH key, never in
git. CI passes it with `--vault-password-file`.

Manual dry run still asked for the **`ansible_ed25519` passphrase**: `ANSIBLE_PRIVATE_KEY_FILE` was
ignored because the key set in the inventory outranks env/config. Fix: pass the CI key as an extra var,
`-e ansible_ssh_private_key_file=~/.ssh/ci_deploy_ed25519` (extra vars beat everything). CI updated.

**Manual run with `-e`: `ok=3 changed=0 failed=0`** — CI key + vaulted sudo work (no change, so no
restart). Committed `vault.yml`, pushed. `deploy` sat on *Waiting*: the Linux runner was still busy
with the old hung deploy (one job at a time) — cancelled it.

**CI run: the Ansible deploy step PASSED in CI.** The post-deploy `/rules` check then failed:
`Manager unreachable at https://10.50.0.110:55000 ... timed out` — it ran on netAdmin, which the
firewall blocks from 55000. Instead of opening that path to the SIEM, moved the check into a new
`verify-deploy` job on the Windows runner (already allowed). Pipeline is now
`validate → detect → deploy → verify-deploy`.

**MILESTONE — FULL PIPELINE GREEN (2026-10-14, run on `9c2ca55`): `validate → detect → deploy →
verify-deploy`, all four jobs passed.** One push now: lints the rules, fires a real Kerberoasting attack
(ART T1558.003 #5) on the workstation, proves Wazuh raised `100201` via the indexer, deploys
`local_rules.xml` to the manager with Ansible (CI key + vaulted sudo), and confirms the rule is loaded
after the deploy. **Phase 6 (CI) is done for Kerberoasting.**

**Pick up here (next session):**
1. Update your own write-ups: `README.md` and `writeups/kerberoasting.md` still describe a `/logtest`
   unit test; it's now a rule-loaded pre-flight + the live atomic (see 10-14 above for the why).
2. Report material from today: logtest can't decode eventchannel events; the machine-account blind
   spot (LocalSystem runner); unattended credentials (passphrase-less key scoped by `from=`, vaulted
   sudo); firewall kept closed and the check moved instead; a narrow sudo rule is impossible with
   Ansible `become`.
3. Hardening backlog: run both runners as services (Windows one under a domain user, not
   LocalSystem); read-only indexer user for `confirm_alert.py`; move `act_runner` binary out of the
   repo folder on netAdmin and gitignore `act_runner`/`.runner`; back up `~/.ansible_vault_pass`.
4. Next technique: restore one of the parked ones from `_later/` (AS-REP roasting is closest to
   Kerberoasting) and take it through the same pipeline.

### 2026-10-14 (later) — Design decision: fix the detect-before-deploy ordering flaw

**The flaw.** `detect` runs before `deploy`, so the attack is judged by the rule *already on the
manager*, not the one in the commit. A commit that silently breaks 100201 (e.g. a regex typo) would
still go green, then get deployed. The pre-flight has the same blind spot: it proves *a* 100201 is
loaded, not *this commit's* 100201.

**Options weighed.**
1. *Staging manager* — the real-world answer, but a Wazuh agent reports to one manager (multiple
   `<server>` blocks = failover, not fan-out), so the DC's 4769s can't reach a second manager without
   repointing the DC agent (production goes blind to the DC meanwhile) or a WEF collector VM (no RAM
   on 16 GB). Two managers on one VM isn't practical either (fixed `/var/ossec`, ports 1514/1515/55000).
2. *Deploy candidate first, roll back on failure* — simple, but a possibly-silent rule *replaces* the
   trusted one for a few minutes.
3. *Checksum guard* — makes the flaw visible, doesn't fix it.

**How a SOC frames it.** Lifecycle: peer review → offline tests → attack sim in a test environment →
production in non-paging monitor mode → promote. Unproven rules do run in production; what's avoided
is *replacing* a trusted rule with an unproven one. The bar: **the trusted detection never stops
working.** My whole lab is effectively the "test environment" tier.

**Chosen: additive candidate (shadow deploy), promote only after detect passes.** The commit's rule
is staged next to the live one under a separate candidate ID, as a child (`<if_sid>100201`) so both
can't compete for the same event (Wazuh = one alert per event, deepest match wins). The attack must
fire the *candidate* ID; only then is the real `local_rules.xml` deployed. Known limit: as a child,
the candidate only sees events the live rule already caught — fine for the regression claim ("the
commit's rule still catches the known attack"), but it can't prove *new* coverage of a widened rule.

**The concrete design (agreed, not built yet):**
- **Candidate in its own file.** Wazuh loads every file in `/var/ossec/etc/rules/`, so the candidate
  goes in `local_rules_candidate.xml`; production `local_rules.xml` is untouched until `detect` passes.
  *Stage* = copy candidate + restart. *Promote* = deploy the real `local_rules.xml` + delete the
  candidate. *Abort* = delete the candidate. Rollback is "delete one file".
- **Always child mode** (`<if_sid>100201</if_sid>`). CI's claim is "the commit's rule still catches the
  known attack" (ART #5 = RC4 roast, already caught by live 100201) — child mode proves exactly that.
  Proving *new* coverage needs a new attack anyway.
- **Pipeline:**
  ```
  validate ─► stage-candidate ─► detect ─► promote ─► verify-deploy
   (linux)       (linux)        (windows)  (linux)     (windows)
                                   └─ on failure ─► discard-candidate
  ```
  `detect`'s pre-flight and `confirm_alert.py` look for the **candidate** ID, not 100201.

**Who builds what:**
- *Claude scaffolds (CI glue):* `ci/make_candidate.py` (reads the commit's rule, gives it the candidate
  ID, swaps `if_group` → `<if_sid>100201</if_sid>`, adds a `candidate` group, writes
  `local_rules_candidate.xml`) + an offline test; candidate-ID support in `rule_loaded.py` /
  `confirm_alert.py`.
- *I write (graded):* `ansible/stage-candidate.yml` (copy → `analysisd -t` → rescue: remove → restart —
  same shape as `deploy-rule.yml`); a "remove the candidate file" task in `deploy-rule.yml`;
  `ansible/discard-candidate.yml`.
- *Together:* wire the new jobs into `detect.yml`.

**Pick up here (next session) — 3 checks on the manager first (`ssh` from netAdmin to `10.50.0.110`):**
1. `sudo grep -A3 '<ruleset>' /var/ossec/etc/ossec.conf` → confirm `<rule_dir>etc/rules</rule_dir>`
   (what makes the separate-file approach work).
2. **Load order (the make-or-break experiment):** hand-write a child rule (any free ID,
   `<if_sid>100201</if_sid>`) into `/var/ossec/etc/rules/local_rules_candidate.xml`, run
   `sudo /var/ossec/bin/wazuh-analysisd -t`. If it complains about a missing `if_sid`, the candidate
   file has to be renamed to load after `local_rules.xml`. **Remove the test file afterwards.**
3. Pick the candidate-ID convention (custom range 100000–120000). Proposed: fixed offset,
   100201 → **110201**. Record it in the manifest so scripts don't hard-code it.
Then: Claude writes `make_candidate.py`; I write the three playbook pieces.

**Still open from earlier today:** update `README.md` + `writeups/kerberoasting.md` (logtest →
pre-flight); report limitations (RC4-only/AES evasion, machine-account blind spot, logtest can't decode
eventchannel); back up `~/.ansible_vault_pass`; ask the advisor whether one technique is enough scope.

### 2026-10-19 — Midpoint presentation built as a local React deck

**What we did.** Built the 12-slide midpoint presentation as a Vite + React + TypeScript app in
`presentation/` (content and speaker notes were fixed in the brief; Claude did the visual system,
motion, presenter tooling and verification). Run with `cd presentation; npm run dev`, then `F` for
fullscreen and `S` for the presenter window. `presentation/README.md` has the full key list.

**What it is.** Fixed 1920 x 1080 stage scaled to any window. Dark "instrument panel" look: Instrument
Serif headlines, Inter body, JetBrains Mono for ids/ports/log lines; one 96px grid texture, 1px rules
instead of boxes. Signature pieces: `LabMap` (four hosts, connectors, a dot that travels
workstation→DC→Wazuh once on entry), `PipelineStrip` (validate→detect→deploy→verify-deploy lighting up
green, or halting at detect on the "today" row of slide 6), `RollingNumber` (60106 → 100201),
`Typewriter` for the `[PASS]` line, `BigStat` for 30/30 and 0/3. Presenter window shows notes at 32px,
the next slide, an elapsed timer and each slide's time window (orange + "OVER" past the end).
`/?print` stacks all slides at 1920 x 1080 for a Ctrl+P PDF backup.

**Verified** with Playwright (`npm run verify`): every slide screenshotted at 1920 x 1080 and 1366 x 768
with all fragments, DOM audit for text below y=984 / past margins / overflow / label-connector
crossings / non-token colours, contrast of every text colour vs bg and panel (lowest is muted at 6.4:1),
a full keyboard walk through all 25 positions and back, digit jumps, reload-to-same-fragment, Esc
overview, `?`, `B`, `F`, click halves, presenter sync both directions, timer, 12-page print at exactly
1920 x 1080 with zero running animations, reduced-motion instant states. 73 checks, all green.

**Two things the brief could not have as written.** (1) The cover headline at 136px needs four lines,
not two; kept 136px and let it draw in line by line. (2) The jobs caption under slide 3's strip is 128
mono characters, which is 1843px at 24px, wider than the 1664px content width, so it wraps to two lines.
Slide 4 falls back to the text version because `public/screenshots/` has no PNGs yet; dropping
`ci-log.png` / `wazuh-alert.png` there and restarting the dev server swaps the real images in.

**Why this matters for the project.** The deck is the midpoint deliverable the pipeline work feeds. It
states the honest status (detect-before-deploy flaw, candidate 110201 fix) exactly as decided on 10-14,
so the next engineering session still starts at the three manager checks in the 10-14 "Pick up here".

**2026-10-19 (later) - Deck text shortened for a lay audience.** Slides 1-7 on-screen text cut to one idea each, with plain-English lines for SIEM and Kerberoasting; IPs, ports and rule internals removed from slide 3 (backup slides 9-12 unchanged). Speaker notes were left verbatim and are now longer than the slides, so trim them to match before presenting. `npm run verify` still passes.

**2026-10-19 (reorder for a lay audience).** Added a "What I used" slide (new slide 2) that introduces Active Directory, the SIEM, Atomic Red Team and the CI/CD pipeline one at a time before the problem is shown, so the later slides' "alarm / attack / pipeline" words already mean something. New order is Title, What I used, Problem, What I built, Proof, Lessons, Flaw, Next, then the four backup slides, for 13 total. The lessons slide was cut from two stats to one (dropped the 0/3 "shortcut test" column; it stays in the notes and backup slide 12) because it needed jargon to explain. Speaker notes for slides 1-8 were rewritten in plain English and the time windows re-timed to still total 5:00 (new slide takes 0:15-0:55; everything after shifts). These are drafts for the user to edit. `npm run verify` passes (now 13 print pages, overview is a 5-wide grid).

### 2026-10-19 (later) — Re-verified the logtest limitation: it is documented upstream behaviour

**Why we looked again.** Revisiting the CI ordering-flaw reasoning, I questioned the 10-14 claim that
`/logtest` simply "can't" unit-test the Kerberoasting rule. Re-read the harness and the sample before
deciding to re-run.

**Two things from re-reading the harness.** (1) `ci/wazuh_client.py` already sends
`log_format: windows_eventchannel`, `location: EventChannel` by default — so the 10-14 result was "asked
for the Windows decoder and still got `json`," the strong form, not a wrong-format mistake. (2)
`tests/samples/4769_kerberoast.json` is the *post-decode* shape (`win.system.*` / `win.eventdata.*`), i.e.
the decoder's output, not the raw wire event — which first looked like the likely culprit.

**Confirmed against upstream docs/threads — the finding stands, with a sharper reason.** The
`windows_eventchannel` decoder is **compiled into Wazuh**, not an XML decoder, and `logtest` only
exercises XML decoders/rules. So a pasted Windows event is claimed by the generic **`json`** decoder *by
design*. The `json` decoder still extracts the `win.*` fields, but the base Windows rule **60000**
(`0575-win-base_rules.xml`) — which every eventchannel rule chains off via the compiled `decoded_as` —
never fires, so it never attaches `windows_security`, so `100201` (hanging off `if_group
windows_security`) is never evaluated. `decoder: json` is therefore *expected*; no input fix changes it.
(Wazuh mailing list 2022 + issues #36029, #36291 — verify against our exact version.)

**The only way to make logtest fire the rule is a hack that breaks our own rule.** Documented workaround:
temporarily edit base rule 60000 to `decoded_as json`, logtest, then revert. On our setup that edit lands
on the **single production manager**, and while in effect it blinds *all* Windows detection (everything
chains off 60000) — exactly the "never degrade the trusted detection" sin the candidate design avoids. A
faithful logtest unit test would need a throwaway manager we don't have. So the conclusion sharpens from
"logtest is limited" to **"logtest cannot *safely* unit-test this rule here; the live atomic + indexer
search is the only real proof"** — a second, independent argument for the integration-test gate. This
*strengthens* the 10-14 decision, it does not overturn it. Report material.

**To optionally see it locally (credential-free):** on the manager, `sudo /var/ossec/bin/wazuh-logtest -v`
and paste a 4769's `full_log` (grab one from `/var/ossec/logs/alerts/alerts.json`) → expect decoder
`json`, `win.*` fields extracted, custom rule not firing. Or via the existing harness where
`WAZUH_API_PASSWORD` is set: `WAZUH_MANAGER_URL=https://10.50.0.110:55000 python ci/logtest_unit.py
--technique kerberoasting` (prints decoder + groups on the miss). *Not yet re-run this session — the
confirmation above is from the docs/threads, not a fresh capture.*

**Next still:** the ordering-flaw fix (candidate 110201) and its 3 manager checks remain the pick-up.

**2026-10-19 (understanding — what netAdmin does).** Coaching session, no code changed. Walked through the netAdmin role for the presentation: netAdmin = the Gitea LXC at `10.60.0.100`, wearing two hats — the Gitea server (receives pushes, triggers the workflow, hands jobs to the Windows runner that polls it) and the `linux` Act runner. Of the four `detect.yml` jobs it runs two: `validate` (sigma check + offline pytest) and `deploy` (ansible → manager `10.50.0.110`, reload); the live attack (`detect`) and `verify-deploy` run on the Windows box because the atomic must fire locally on a Windows target. Framed slide 4's "runs the tests" as an honest lay simplification — the precise line is "netAdmin is the CI brain: receives the push, runs the safe offline checks, hands off the live-attack job, then deploys." Left the user a check-for-understanding (why the attack can't run on netAdmin) rather than ghost-writing the explanation.

**2026-11-09 (progress report 2 - facts gathered).** No code changed. Dr. Izaddoost asked for a one-page "done so far / next development" summary, due 11/12, reviewed Fri 11/13. Claude pulled the facts from this journal and the git log (done: lab, Kerberoasting rule 100201, Ansible deploy, four-job CI green on 10-14, midpoint deck; next: candidate 110201 ordering fix, then AS-REP / DCSync / PtH, heatmap, write-ups) and handed them over as bullet points for the user to write up in their own words. The repo shows no pipeline work since 10-19, so the engineering pick-up is unchanged: the three manager checks in the 10-14 "Pick up here".

### 2026-11-11 — The three manager checks for the candidate design: all pass

Run by hand on the manager (`ssh` from netAdmin to `10.50.0.110`). No project files changed.

1. **Rule folder.** `sudo sed -n '/<ruleset>/,/<\/ruleset>/p' /var/ossec/etc/ossec.conf` shows
   `<rule_dir>etc/rules</rule_dir>` under "User-defined ruleset". Wazuh loads every file in
   `/var/ossec/etc/rules/`, so a separate candidate file is picked up without touching `ossec.conf`.
   (The first try, `grep -A3 '<ruleset>'`, only showed the default `ruleset/rules` line: three lines
   of context stop before the user-defined section.)
2. **Load order.** A throwaway `local_rules_candidate.xml` with one child rule (id 110999,
   `<if_sid>100201</if_sid>`) passed `wazuh-analysisd -t`: exit code 0, no warning about a missing
   parent. The filename `local_rules_candidate.xml` works as is (`.` sorts before `_`, so
   `local_rules.xml` is read first). Test file removed and `-t` re-run clean; the manager was never
   restarted, so the test rule was never live.
3. **Candidate ID.** `grep -rn 'id="1102'` over `etc/rules` and `ruleset/rules` returns nothing, so
   110201 is free. Convention on the table: live ID + 10000 (100201 → 110201).

**What this does and does not prove.** `-t` proves the ruleset compiles with a child in a second
file. It does not prove the child fires on a real 4769; the first staged `detect` run proves that.

**Pick up here:** write `ansible/stage-candidate.yml` (mine; same shape as `deploy-rule.yml`: copy,
`analysisd -t`, rescue removes the file, restart). Claude's `ci/make_candidate.py` is not written
yet and waits for my go-ahead.

**2026-11-11 (later) - Check 2 is in doubt, re-test needed.** Claude flagged that Wazuh's `<rule_dir>`
only loads files whose name matches a pattern, and the documented default is `_rules.xml$`.
`local_rules_candidate.xml` does not end in `_rules.xml`, so the exit code 0 above may only mean the
test file was ignored, not that the child rule compiled. Not yet confirmed on this manager. Re-test:
put deliberately broken XML in a file with that name and run `wazuh-analysisd -t` (exit 0 = ignored);
then repeat with a name that ends in `_rules.xml` and sorts after `local_rules.xml`
(proposed `zz_candidate_rules.xml`). The candidate filename in the design depends on the result.
Also merged GitHub into the netAdmin clone; the four Gitea-only test commits only added `act_runner`
to `.gitignore` and the words "made a change" to the comment at the top of `local_rules.xml`.

**2026-11-11 (later still) - Check 2 stands; the doubt was wrong.** Re-test on the manager: a
deliberately broken `local_rules_candidate.xml` made `wazuh-analysisd -t` fail with
`ERROR: (1226): Error reading XML file 'etc/rules/local_rules_candidate.xml'` (exit code 1). So this
manager does read that filename, and the earlier exit code 0 with the valid child rule was a real
pass. The same broken file renamed `zz_candidate_rules.xml` failed the same way, so both names are
read. Decision: keep `local_rules_candidate.xml` as designed on 10-14. Useful side result for the
report: a broken file in `etc/rules` makes `-t` fail loudly, which is exactly what the
stage-candidate playbook relies on to catch a bad candidate before any restart. The broken test file
must be deleted before anything restarts the manager.

### 2026-11-11 (evening) — `ansible/stage-candidate.yml` written and its failure path proven

**What I wrote.** `ansible/stage-candidate.yml` on netAdmin, starting from a copy of `deploy-rule.yml`.
Differences: the variable points at `/var/ossec/etc/rules/local_rules_candidate.xml` (the playbook
never references `local_rules.xml`); the copy source is `../build/local_rules_candidate.xml`; no
`backup: true`; the rescue deletes the candidate (`ansible.builtin.file`, `state: absent`, no `when`)
instead of restoring a backup; restart and report are gated on `candidate_copy is changed`.
Syntax check passed. Claude reviewed; I typed it.

**Failure-path test (real run against the manager, CI key + vault password).** With a deliberately
broken `build/local_rules_candidate.xml`: copy `changed` → `wazuh-analysisd -t` FAILED (rc 1,
`ERROR: (1226) Error reading XML file 'etc/rules/local_rules_candidate.xml'`) → delete task
`changed` → fail message. Recap `ok=2 changed=2 failed=1 rescued=1`, no restart task ran. So a bad
candidate is caught before any restart, removed, and the play fails so CI goes red.

**Why the play must end failed.** A rejected candidate has to stop the pipeline; a play that cleaned
up and reported success would let `detect` run with no candidate staged.

**Not done yet.** Success path is untested on purpose: a staged test rule would sit on top of live
100201 until removed, so that test waits for `discard-candidate.yml`. Cosmetic: the copy task is
still named "Copy local_rules.xml to the manager". Nothing committed on netAdmin yet (new playbook,
`build/` should be gitignored).

**Pick up here:** write `ansible/discard-candidate.yml` (delete the candidate, `-t`, restart only if
a file was actually removed, health check). Then the success-path test: stage a valid candidate,
confirm 110201 is loaded, discard, confirm it is gone. Still open: confirm the +10000 ID convention,
and say whether Claude writes `ci/make_candidate.py`.

**2026-11-11 (night) - `ansible/discard-candidate.yml` written; "nothing to discard" path proven.**
I wrote it from a copy of the stage playbook: remove the candidate file (`state: absent`, registered),
`wazuh-analysisd -t`, restart only when the remove task changed something, health check. Claude's
review caught one indentation error in the remove task and leftover "stage" wording; I fixed them.
Real run against the manager with no candidate staged: remove `ok`, validate `ok`, restart
`skipping`, health check `ok`, recap `ok=3 changed=0 failed=0 skipped=2`. So discard is safe to run
when there is nothing to remove, and it does not restart the manager for no reason (that is what the
`when` on the restart buys). Still untested: the path where a candidate really is staged and then
discarded. That is the next test, and it needs a valid candidate file in `build/`.

**2026-11-11 (night) - Success path: stage then discard, round trip done.** With a valid hand-written
candidate in `build/local_rules_candidate.xml` (id 110201, level 12, `<if_sid>100201</if_sid>`), I ran
`stage-candidate.yml`, listed `/var/ossec/etc/rules/` on the manager, ran `discard-candidate.yml`, and
listed the folder again: the candidate file is gone after discard. (Reported by me; the playbook
output for these runs was not pasted into the session.) Lesson: `ssh host 'sudo ...'` fails with
"a terminal is required to read the password"; `ssh -t` gives sudo a terminal.

Both playbooks now have their main paths exercised against the real manager: stage rejects a broken
candidate and cleans up; stage accepts a valid one; discard removes it; discard is a no-op when
nothing is staged.

**Pick up here:** (1) add `build/` to `.gitignore`, commit the two playbooks on netAdmin; (2) my
remaining Ansible piece: a "remove the candidate file" task in `deploy-rule.yml` so promote leaves no
candidate behind; (3) Claude's pieces, waiting for my yes: `ci/make_candidate.py` and `--candidate`
support in `rule_loaded.py` / `confirm_alert.py`; (4) together: the new jobs in `detect.yml`.

**2026-11-11 (late) - Claude's two CI pieces written (uncommitted on the Windows clone).**
I said yes, so Claude wrote the glue the 10-14 plan assigned to it:
- `ci/make_candidate.py`: reads rule 100201 from the commit's `rules/wazuh/local_rules.xml`, rewrites
  it as id 110201 with `<if_sid>100201</if_sid>` in place of `if_group`, prefixes the description with
  `[candidate]`, adds the `candidate` group, and writes `build/local_rules_candidate.xml` (the exact
  path my `stage-candidate.yml` copies from; `build/` is gitignored). The `<field>` lines are copied
  untouched, because those are what a commit can break. It refuses a candidate ID that collides with
  a real rule or is outside 100000-120000.
- `tests/samples/manifest.json`: new `"candidate_rule_id": "110201"` (live ID + 10000), so no script
  hard-codes the ID.
- `ci/rule_loaded.py --candidate` and `ci/confirm_alert.py --candidate`: look for the candidate ID.
  `confirm_alert.py --candidate` matches on rule.id ONLY. Without the flag it accepts the rule id OR
  the ATT&CK id, and the candidate carries the same ATT&CK id as live 100201, so a broken candidate
  would have passed on the live rule's alert. Report material.
- `ci/test_offline.py`: 4 new tests for the candidate.

**Verified here:** all four scripts compile; the generated file has the expected shape; the same
assertions as the new tests pass when run with plain Python. **Not verified here:** the pytest suite
itself (pytest is not installed on the Windows machine and installing it was blocked), and nothing has
talked to the manager or indexer. First real proof = `validate` in CI and a staged run.

**Pick up here:** commit + push these from Windows, pull on netAdmin; run `python3 ci/make_candidate.py`
there and stage the generated file with my playbook; then my "remove the candidate" task in
`deploy-rule.yml`; then the `detect.yml` jobs together.

**2026-11-11 (late) - Promote path proven by hand: generated candidate staged, then removed by `deploy-rule.yml`.**
On netAdmin, after pulling Claude's CI pieces: `python3 ci/make_candidate.py` wrote
`build/local_rules_candidate.xml` (110201, child of 100201, my six `<field>` lines unchanged).
`stage-candidate.yml` with that generated file: copy `changed`, `-t` `ok`, restart `changed`, healthy,
`failed=0`. First time a candidate built from my real rule compiled and loaded on the manager.

I then added my last Ansible piece to `deploy-rule.yml`: a `candidate_rules` var, a "discard the
candidate file when promoting" task inside the block (before `-t`, so the check sees the ruleset as it
will be after the restart), and the restart now runs when the rule copy OR the candidate removal
changed. Real run: copy `ok` (rule unchanged), remove `changed`, `-t` `ok`, restart `changed`,
healthy, `ok=6 changed=2 failed=0`. The restart firing although the copy said `ok` is the point:
deleting a file does not unload a rule, Wazuh keeps it in memory until restart, so without the wider
`when` a CI-only commit would have left 110201 live after a "successful" promote.

**State:** every piece of the candidate flow has now been run by hand against the real manager:
generate, stage (good and broken), discard (staged and not staged), promote. Not yet proven: that an
attack actually fires 110201 (needs the Windows runner), and none of it is wired into `detect.yml`.

**Pick up here:** commit `deploy-rule.yml` on netAdmin; then rewire `detect.yml` (together):
validate → stage-candidate → detect (`--candidate`) → promote → verify-deploy, plus discard-candidate
on failure.

**2026-11-11 (late) - `detect.yml` rewired for the candidate flow (written by Claude, uncommitted, NOT yet run).**
The `validate` job went green on Gitea with the four new candidate tests. I asked Claude to write the
workflow change because CI wiring is the part I do not know how to write; I review it. New order:
`validate → stage-candidate → detect → promote → verify-deploy`, plus `discard-candidate`.
- `stage-candidate` (netAdmin): `make_candidate.py`, then my `stage-candidate.yml`.
- `detect` (Windows): same three steps, but the pre-flight and the indexer check use `--candidate`,
  so the alert has to come from 110201.
- `promote` (netAdmin): the old `deploy` job renamed; my `deploy-rule.yml` now also removes the candidate.
- `verify-deploy` (Windows): unchanged.
- `discard-candidate` (netAdmin): `needs: [stage-candidate, detect, promote]`, `if: failure()`; runs my
  `discard-candidate.yml`.

**Not verified:** the file could not be YAML-parsed on the Windows machine (no PyYAML), and nothing has
run. Two things only a real run can show: (1) whether an attack really fires 110201; (2) whether
Gitea 1.23.4 honours a job-level `if: failure()` so discard actually runs when detect fails.

**Pick up here:** commit + push `detect.yml` from Windows, pull on netAdmin, push to Gitea, watch the
run. Then a deliberate red test: break a `<field>` in the rule on a branch-free throwaway commit,
confirm detect goes red on 110201, discard runs, and 100201 is still live; then revert.

**MILESTONE 2026-11-11 - candidate pipeline GREEN end to end (reported by me from the Gitea run).**
`validate → stage-candidate → detect → promote → verify-deploy` all passed on the first run of the
rewired `detect.yml`. The ordering flaw from 10-14 is closed for the green case: the attack is now
judged by the commit's rule (staged as 110201), and the real `local_rules.xml` is only deployed after
that rule fired. Evidence to capture for the report: the `detect` log line
`[PASS] Found N alert(s) for rule.id=110201`, and `discard-candidate` showing as skipped.

**Still unproven: the red case.** Nothing has shown yet that a broken commit goes red, that
`discard-candidate` actually runs on Gitea 1.23.4 (`if: failure()`), and that 100201 stays live.

**Pick up here - the red test.** Add one line to rule 100201 that the offline sample satisfies but a
real roast does not, e.g. `<field name="win.eventdata.ipAddress">10\.10\.50\.25$</field>` (the sample's
source IP; the live attack comes from 10.20.0.101). `validate` should stay green (this is the kind of
break offline tests cannot see), `stage-candidate` green, `detect` RED on 110201, `promote` skipped,
`discard-candidate` runs. Then confirm 100201 is still loaded and revert the commit.

**MILESTONE 2026-11-11 - RED TEST PASSED: a broken commit is stopped before production (reported by me from the Gitea run).**
I added `<field name="win.eventdata.ipAddress">10\.10\.50\.25$</field>` to rule 100201 and pushed to
Gitea only. That line matches the saved sample event but not a real roast from 10.20.0.101.
- `validate`: green. The offline tests could not see the break (the sample still matches).
- `stage-candidate`: green. The broken rule still compiles and loads as 110201.
- `detect`: RED at the integration test after the full 240 s; no alert from 110201.
- `promote`, `verify-deploy`: did not run. The broken rule was never deployed.
- `discard-candidate`: ran and went green. So Gitea 1.23.4 does honour the job-level `if: failure()`.
Screenshots taken (job list, `[FAIL]` line).

**Why this is the result that matters.** Before today this exact commit would have gone green: the
attack would have been caught by the old rule already on the manager, and the broken rule would then
have been deployed, silently ending Kerberoasting detection. Now the commit's own rule has to catch
the attack. Report material: a rule that passes every offline test but misses the live attack.

**Still to do:** confirm on the manager that `local_rules_candidate.xml` is gone; `git revert` the red
commit and push to Gitea; confirm the pipeline is green again. Known limit, unchanged: as a child of
100201 the candidate can only prove the commit still catches what the live rule catches, not new
coverage from a widened rule.

**2026-11-11 (close) - Recovery confirmed; ordering-flaw fix is done for Kerberoasting.**
After the red run, `ls` on the manager showed no `local_rules_candidate.xml` (discard worked). I
reverted the deliberate break (`git revert`), pushed to Gitea, and the pipeline went fully green
again. So in one evening the same pipeline has shown: green on a good rule, red on a broken rule with
the broken rule kept out of production, and green again after the fix.

**Who built what (for the report).** Mine: the three manager checks, `ansible/stage-candidate.yml`,
`ansible/discard-candidate.yml`, the remove-candidate task and wider restart condition in
`deploy-rule.yml`, all test runs against the manager, the red test. Claude: `ci/make_candidate.py`,
the `--candidate` options, the manifest field, the four offline tests, the `detect.yml` rewiring;
review of my playbooks.

**Pick up here (next session):**
1. Update the one-page progress report (due 11/12): the ordering fix moves from "next" to "done".
2. Rewrite my write-ups: `README.md` and `writeups/kerberoasting.md` still describe `/logtest` and the
   old four-job pipeline.
3. Ask Dr. Izaddoost on Fri 11/13 whether one technique done thoroughly is enough scope.
4. Next technique: AS-REP roasting from `_later/` through the same pipeline.
5. Cosmetic: the copy task in `stage-candidate.yml` is still named "Copy local_rules.xml to the manager".

### 2026-11-18 - Choosing the next route: more attacks before Terraform or AI

No code changed. I had three routes on the table: Terraform + Ansible for the lab, an AI layer, or
more attacks. Decision: more attacks first. One detection through the pipeline is a demo; a second
and third show the method generalizes, and it is the work I can defend line by line. Terraform (one
Linux guest built from code) comes after that, AI last as an optional extra.

We also re-checked the state of the ordering-flaw fix: it has been done since 11-11 (candidate 110201,
red test, recovery), so there is nothing left to do there.

**Pick up here (next session):**
1. AS-REP roasting, starting the same way as Kerberoasting: fire it by hand and read the real 4768
   before trusting rule 100211, which has never been live-verified.
2. Still open from 11-11: rewrite `README.md` and `writeups/kerberoasting.md` (they still describe
   `/logtest` and the old four-job pipeline); rename the copy task in `stage-candidate.yml`.
3. Known limit to keep in mind for new techniques: a candidate is a child of the live rule, so it can
   only fire if the live rule already fires.

### 2026-11-18 (later) - AS-REP roasting: three things broke before the rule could fire

**Goal:** take AS-REP roasting (T1558.004) through the same path as Kerberoasting, starting with a
hand-fired attack against the rule already on the manager (100211, never live-verified).

**1. The SIEM was down and nobody knew.** The Wazuh VM's disk was 100% full; the manager and indexer
had been dead since 11-16 (`SQLite: database or disk is full`). Half the virtual disk had never been
allocated: `lvextend -l +100%FREE -r /dev/ubuntu-vg/ubuntu-lv` took root from 48 GB to 96 GB online.
The manager then still timed out on start. Cause: a stale `/var/ossec/var/start-script-lock` and stale
`.pid` files in `/var/ossec/var/run` from the 11-17 boot on a full disk; `wazuh-control` waited on the
lock until systemd killed it at 45 s. Removing the lock and the stale pid files fixed it. Not yet
known: what filled the disk (Wazuh logs + queue are under 7 GB). Report material: for two days every
detection in this project was silently off, and no test told me.

**2. Before removing Splunk** from that VM I backed up the 16 alerts I wrote in Feb 2026, the OPNsense
field extractions and my search history to `projectideas/splunk-rules-backup` on my PC (outside this repo).

**3. The attack.** `svc_legacy` created with "Do not require Kerberos preauthentication". Atomic
T1558.004 test 1 (Rubeus `asreproast`). Defender quarantined `rubeus.exe` twice until
`Add-MpPreference -ExclusionPath C:\AtomicRedTeam` was actually saved (run elevated, then check with
`Get-MpPreference`). After that: `[+] AS-REQ w/o preauth successful!`

**4. Rule 100211 did not fire, for two separate reasons.**
- *Structure.* It was still the pre-authored level-0 `<decoded_as>` parent (100210) + `<if_sid>`
  child, the same shape that failed for Kerberoasting on 09-02. I rewrote it as one level-12 rule on
  `<if_group>windows_security</if_group>` and deleted 100210. (My first attempt kept `id="100210"
  level="0"`, which would have matched silently and never alerted.)
- *A wrong field value.* Even restructured it stayed silent. Auditing was fine ("Kerberos
  Authentication Service" = Success). Stock Wazuh has no alerting rule for 4768, so the events were
  arriving and being dropped unseen. Probe: on netAdmin only (not committed) I commented out the
  `preAuthType` and `ticketEncryptionType` lines so 100211 alerted on every 4768, fired again, and
  read the real events off the manager:

  | | roast (`svc_legacy`) | my normal logon |
  |---|---|---|
  | `preAuthType` | `0` | `2` |
  | `ticketEncryptionType` | `0x12` | `0x12` |
  | `sessionKeyEncryptionType` | `0x17` | `0x12` |

  The TGT is encrypted with krbtgt's AES key whatever the client asks for, so
  `ticketEncryptionType ^0x17$` can never match on this DC. The RC4 that Rubeus requested shows up in
  `sessionKeyEncryptionType`, a field the newer 4768 format (version 2) adds. The parked sample said
  `0x17`: it was a made-up fixture, and the rule had been written to match the fixture. (In Event
  Viewer I first read "Pre-Authentication Type 2"; that was one of my own logons, not the roast.)

**Why this matters for the thesis.** Rule, sample and offline tests all agreed with each other and all
were wrong about the real event. Only firing the attack showed it. It is the 09-02 lesson again, plus
a new one: an offline sample has to be a real capture.

**Known limit hit for real.** A candidate is a child of the live rule, so while live 100211 could not
fire, CI could not have proven a fix. The first working version had to be deployed by hand with
`deploy-rule.yml`.

**Who did what.** Mine: the account, the attack runs, the Defender exclusion, the disk and manager
fixes on the VM, the rule rewrite, the probe edit and deploys. Claude: diagnosis over SSH (read-only),
the Splunk backup copy, moving the parked AS-REP files back, the manifest case (candidate 110211), the
restored negative test, and replacing the fixture `tests/samples/4768_asrep.json` with the real event
captured at 22:23 UTC.

**Pick up here:**
1. Replace the `ticketEncryptionType` line in 100211 (options: `status ^0x0$`, or
   `sessionKeyEncryptionType ^0x17$`). Until then the offline test for the AS-REP sample fails, which
   is correct.
2. On netAdmin: `git checkout rules/wazuh/local_rules.xml` to drop the probe.
3. Update `rules/sigma/asrep_roasting.yml` to match the rule (it still says `TicketEncryptionType 0x17`).
4. Commit, push, let the Kerberoasting run promote the file, then run the pipeline from Gitea with
   technique `asrep_roasting`.
5. Rewrite `writeups/asrep_roasting.md` (pre-generated, describes the wrong event) and the convention
   comment at the top of `local_rules.xml` (still describes parent/child).
6. DCSync (100220/221) and PtH (100230/231) still have the parent/child shape; expect the same failure.
7. Later: find what filled the VM disk; remove my PC's SSH key from the manager and `robert` from the
   `wazuh` group when today's work is finished.

**2026-11-18 (close) - AS-REP roasting is green through the pipeline.**
I chose `status ^0x0$` in place of the ticket-encryption line, so 100211 is: 4768 + `preAuthType 0` +
`status 0x0`. Sigma rule changed to match.
- Run #18 (push, commit `c4f7d81`): Kerberoasting pipeline fully green; candidate 110201 fired at
  22:40:11 UTC; promote put the final `local_rules.xml` on the manager at 22:40. First time the AS-REP
  Sigma file and the real 4768 sample went through `sigma check` and the offline tests in CI.
- AS-REP run, started by hand in Gitea (Actions -> `detect.yml` -> Run workflow, technique
  `asrep_roasting`). First attempt went RED at "Fire the live atomic": the manager shows the candidate
  staged at 22:45:25 and discarded at 22:45:57, with no AS-REP alert in between, so the attack never
  ran and the step failed within about 30 seconds. `discard-candidate` did its job. I re-ran all jobs:
  staged 22:48:33, **candidate 110211 fired at 22:49:02** on `svc_legacy` from 10.20.0.101, promoted
  22:49:27, no candidate file left behind.
- The cause of the first failure is unknown. I had switched terminal tabs on IT-RGARCIA, away from the
  runner's tab, but that should not stop a job; the step's log was replaced by the re-run. If it
  happens again: save the red step's log before re-running.

**Two techniques now go through the pipeline: Kerberoasting (100201) and AS-REP roasting (100211).**

Still open: items 5-7 of the list above (write-up, header comment in `local_rules.xml`, DCSync/PtH
structure, what filled the disk, access clean-up), plus two wordings that are now wrong: the rule
description says "issued an RC4-HMAC TGT" though the rule no longer checks for RC4, and the Sigma
`Status` line still carries the old RC4 comment.

**2026-11-18 (DCSync start).** Rewrote 100221 as a single `if_group windows_security` rule on 4662
(deleted the 100220 parent), properties-GUID line commented out for a first probe fire. Could not fire
yet: Atomic T1003.006-1 needs Mimikatz, which Defender blocked (AMSI on the download cradle, not the
file - folder ExclusionPath does not cover command-line/AMSI detections; realtime off needs Tamper
Protection off first), and then the GitHub download timed out (ReadConsole / 120s - likely lab
isolation on IT-RGARCIA, same as the Wazuh VM feed). Committed the probe to deploy via the next
kerberoasting promote. Still to do: get Mimikatz onto IT-RGARCIA (or DCSync from a Linux box via
Impacket secretsdump), confirm robert.garcia has Replicating Directory Changes/-All and DS-Access
auditing is on, fire, read the real 4662 off the manager, then restore the properties condition to
what the real event shows. Defender was turned off on IT-RGARCIA for the attempt - must be restored.

**2026-11-18 (DCSync live-verified + wired).** Fired Atomic T1003.006-1 (Mimikatz dcsync /user:krbtgt) after disabling Defender on IT-RGARCIA (AMSI blocked the download cradle; Tamper Protection off in the GUI first, then realtime off; fired before restoring, so Defender must be turned back on). The loose probe 100221 caught four 4662 at 00:22:06 UTC, subjectUserName robert.garcia. Real properties: %%7688 {1131f6ad-9c07-11d1-f79f-00c04fc2dcd2} {19195a5b-...} = DS-Replication-Get-Changes-All. Unlike the AS-REP 0x17, the held-back GUID regex DOES match the real event, so the properties line is restored. Wired into the pipeline like AS-REP (dcsync sigma/writeup out of _later, real 4662 sample, manifest candidate 110221, negative test). Offline checks pass; candidate builds. NEXT: push, kerberoast run promotes, dispatch pipeline technique dcsync. Still: restore Defender on IT-RGARCIA; fix writeups/dcsync.md (says actor lowpriv, was robert.garcia); PtH still parent/child; find what filled the disk; close access (key off manager, robert out of group wazuh).

**2026-11-23 (final report planning).** Got the CSC/ITC 492 final report guidelines: 30-40 pages,
double-spaced, Times New Roman 12, sections in order: cover, table of contents, introduction,
background / literature review, methodology, system implementation, results / evaluation, conclusion
and future work, references, glossary. Must follow the sample report on Canvas (not yet compared).
Drafted a rough outline mapping repo material to those sections; no report file created yet.

**2026-11-23 (Pass-the-Hash T1550.002, rule 100231).** Fourth and last planned technique. No probe
rule needed this time: stock rule 60106 already logs every 4624 into alerts.json, so the cheap-capture
path worked (archiving is off; manager healthy at 46% disk). IT-rgarcia is Wazuh agent 001 (10.20.0.101)
and forwards the Security channel, but sent ZERO 4624 today — Audit Logon success was not enabled on the
workstation (DCs get it via domain policy, workstations don't by default). Enabled it:
`auditpol /set /subcategory:"Logon" /success:enable`.

Captured two REAL type-9 events to compare. (1) Benign baseline via `runas /netonly /user:canarylab\pthcanary cmd`
and (2) Mimikatz: Atomic T1550.002-1 (`sekurlsa::pth /user:Administrator`, Defender off; the atomic module
first failed to load in the runas-administrator session until `Set-ExecutionPolicy -Scope Process Bypass`).

KEY FINDING: on the source host, Mimikatz pth is INDISTINGUISHABLE from a legitimate `runas /netonly`.
Both produce 4624 / logonType 9 / logonProcessName `seclogo` / authPackage `Negotiate` / processName
svchost.exe. Field-by-field the only differences are the account values (attacker/context-supplied) and
`elevatedToken` (%%1842 vs %%1843) — and that is circumstantial (the canary ran from an elevated prompt),
not a reliable PtH tell. The old parked rule guessed exactly `seclogo`+`Negotiate`, which turns out to be
the signature of benign runas, not something unique to Mimikatz.

Chose Option 3 (risk-based narrowing): require `targetOutboundUserName` to be a privileged account
(`(?i)^administrator$`), i.e. a NewCredentials logon ASSUMING a high-value identity. The Mimikatz event
assumed `Administrator` (fires); the canary assumed `pthcanary` (does not). This gives a real TP sample
AND a real FP sample, both captured today. Rewrote 100231 as a single `if_group windows_security` rule
(dropped the 100230 parent) with the five fields + the targetOutbound discriminator; description now names
the actor (subjectUserName) vs the assumed identity (targetOutboundUserName). First paste had `<if_groups>`
(not a real tag) and omitted the discriminator — caught in review (the if_groups typo is a live-only bug;
the offline model chains only via if_sid so it would not have caught it).

Wired in: real TP sample tests/samples/4624_pth.json, real FP sample tests/samples/4624_runas_netonly.json,
manifest case (candidate 110231), two negatives in test_offline.py (the real canary must not fire; a type-3
logon must not fire). Un-parked sigma + writeup; emptied manifest.parked.json and deleted the parked negative
test and the fabricated 4624 sample. All 38 offline tests pass; candidate builds.

Documented limitation / future work: robust PtH detection belongs on the TARGET/DC side — the NTLM network
auth that USES the hash (4624 type 3 with NtLmSsp, or 4776 on the DC). The atomic passes a fake hash, so no
network auth fires and that path can't be verified with this test; Option 3 is the verifiable source-host
approximation.

NEXT: push; the push run re-greens kerberoasting; then dispatch pipeline technique `pass_the_hash` (Defender
must stay OFF on IT-rgarcia for the pipeline's atomic fire). Still to do: user updates sigma (add
TargetOutboundUserName condition; fix the description that wrongly claims runas doesn't produce this combo)
and writeups/pass_the_hash.md (indistinguishability finding + Option 3 rationale + DC-side future work);
restore Defender on IT-rgarcia; remove robert from wazuh group again at session end.

**2026-11-23 (PtH live-verified + major lab outage).** Committed b9eb1b2, pushed. The push run defaulted
to TECH=kerberoasting (that's the push default) and went green — proved no regression and deployed the
full local_rules.xml (incl. 100231) via promote, but did NOT test PtH (it polled rule.id=110201). PtH
needs an explicit workflow_dispatch of technique=pass_the_hash.

Runner troubles, in order: (1) pwsh 7 on IT-rgarcia crashed on launch for every window — "Fatal error.
Internal CLR error. (0x80131506)" / exit 0xc0000005 — even -NoProfile; Windows PowerShell 5.1 was fine.
pwsh 7 uses .NET 8/9; a wedged runtime after an update. Fixed by reboot (+ the detect job then ran pwsh
fine). (2) The reboot reverted the local `auditpol /set Logon success` (domain GPO reapplies on boot) and
re-enabled Defender. Re-enabled audit; had to disable Defender again. (3) With Defender off, the atomic
spawned Mimikatz but then "Process Timed out after 120 seconds" - sekurlsa::pth /run:cmd.exe opens an
interactive cmd that never exits in the non-interactive runner. BUT the 4624 is created when pth starts,
before that hang: candidate 110231 FIRED at 22:59:22 on the real event (targetOutboundUserName
Administrator). **PtH is live-verified.** A clean green dispatch is still pending - likely just needs the
atomic made non-interactive (input command_to_run that exits, or -TimeoutSeconds) so the Fire step does
not sit 120s; the run may actually have been about to pass when the host died.

Then the host died: Proxmox local-lvm (lvmthin pool `data`) hit 100.00% (Meta% fine at 3.9%), which
froze every VM on it one by one (4 down). Root cause: thin pool over-committed + accumulated VM snapshots.
Freed it with `qm delsnapshot` on stale restore points (105 BeforeDockerTerraform, 100 WSUS-04-08-2026,
100 beforeFixRBACScript, 101 UsersToDepts-DeptsToGroups) - pool 100% -> 78.69%. The DC (VM100 "server",
UEFI/virtio-scsi) then would not boot: landed in the Windows_Server.iso WinPE which lacked the vioscsi
driver, so the disk was invisible. `drvload D:\vioscsi\...\vioscsi.inf` made it visible; `chkdsk /f`
fixed "free space marked as allocated in the volume bitmap" (dirty-shutdown NTFS damage); DC booted.
Manager VM (105) came back but wazuh-manager failed to start: stale start-script-lock (a DIRECTORY -
needs `rm -rf`, not rm -f) left by killed starts, plus a slow post-crash start that tripped systemd's 45s
TimeoutStartSec. Fixed: rm -rf the lock dir + `wazuh-control start` directly (systemctl still shows
failed - cosmetic; all 9 daemons run and ingest). Lab fully recovered: DC + IT-rgarcia reporting, manager
ingesting real-time.

NEW action items from this session: (a) clean pass_the_hash dispatch (make the atomic non-interactive
first); (b) DCSync 100221 is a FALSE POSITIVE on `LOCAL SERVICE` - fired 13x today; needs a reduction
(negate LOCAL SERVICE / NETWORK SERVICE / SYSTEM, or require a non-service subject); (c) add a local-lvm
usage alert on the Proxmox host + prune old VM snapshots so the pool never hits 100% again; (d) PtH sigma
+ writeup content still to update (see prior entry).

### 2026-11-30 - Final presentation prep (presenting Fri 2026-12-04)

Presentation date settled: Friday Dec 4. Format per course guidelines: 7 minutes total = 3 min slides +
4 min demo; points deducted for running over or under. Final report is NOT due Friday.

Read the two Canvas sample decks (Spring 2023). Flow to copy: Title -> Introduction -> Methodology
(diagrams) -> Implementation (per-tool, code beside result) -> Future goals -> Thanks -> Demo ->
References (IEEE, numbered citations on tool slides). One sample embeds a recorded demo video, so a
recording is an accepted fallback. Samples are ~30 slides for a longer slot - copy the flow, not the length.

Built the final deck: 9 slides in presentation/src/slides/final/ (midpoint slides kept, exported as
`midpointSlides`). Talk windows total 3:00 across slides 1-7. Exported to
presentation/final-presentation.pdf. Demo slide plays presentation/public/demo.mp4 when that file exists.
Still to fill: PROFESSOR and SECTION in final/shared.ts; speaker notes are drafts to reword; reference
URLs to be opened and checked.

Demo plan (hybrid): a red run already in Gitea history; trigger a kerberoasting run at the start of the
talk so it runs behind the slides; then show the rule diff, the live run, the Wazuh alert (filter to
100201 - DCSync FP noise), the red run, the green check. Backup = screen recording of the same flow.
The full pipeline will not fit in 4 minutes on its own (confirm_alert timeout alone is 240s).

Open before Friday: timed kerberoasting run; pick/create the red run; record the backup video; test the
VPN from campus Wi-Fi plus a phone hotspot; three timed rehearsals. Deliberately dropped this week:
clean pass_the_hash dispatch, DCSync LOCAL SERVICE FP, docs cleanup.

Later the same day:
- Lab check from the manager: all 9 Wazuh daemons up, rules 100201/100211/100221/100231 loaded, DC
  reporting. local-lvm at 82.9% (310.5 of 374.5 GB) with NO snapshots on any VM (100-109), so that is real
  disk usage; nothing quick to reclaim. No new snapshots/VMs before Friday; re-check Friday morning.
- Timed kerberoasting runs: #26 via workflow_dispatch = 1m37s (no rule change, so promote deployed
  nothing); candidate alert 110201 for svc_sql at 20:55:37 UTC, candidate removed 19s later. Then commit
  3fde918 ("Kerberoasting: clarify rule 100201 description") pushed through GitHub -> netAdmin -> Gitea:
  candidate alert 21:29:39, promoted rule on the manager 21:29:56, analysisd restarted 21:30:03.
  A full run fits inside the 4-minute demo, so the demo is fully live (push at the start of the demo).
- Gitea titles a run with the head commit's message, not the technique - a dispatch run showed up as
  "Pass-the-Hash: ...". For the demo, trigger with a commit whose message starts "Kerberoasting:".
- During a run the alert carries the CANDIDATE id (110201), not 100201 - the Wazuh demo tab must filter
  on 110201. Wazuh restarts ~20s after promotion; the Wazuh step of the demo is not yet rehearsed.
- Red run for the demo: #23 (PtH, failed in detect, 5m13s). Still to confirm the failing step is the
  alert check and not Install tooling. #24 (52s) is probably the pwsh crash - do not use it.
- Backup video recorded (2:26, Gitea via the Proxmox console, no Wazuh segment) ->
  presentation/public/demo.mp4, gitignored (300 MB, shows lab screens). It must be copied to the
  presentation laptop by hand.
- Deck edits after review: tools slide moved ahead of the pipeline slide; validate described as "tests the
  rule offline with saved logs of a real attack" (Sigma is linted but never converted or deployed - the
  Wazuh XML is hand-written); results slide now states the PtH automation challenge (Mimikatz blocked by
  Defender; the atomic's cmd.exe never exits -> timeout) instead of the 4624 finding. Professor on the
  title slide: Dr. Alireza Izaddoost. Class: Fridays 5:30 PM, WH F144.
- Access note: no VPN from the home PC (LAN + plain SSH); the VPN is only for off-site, i.e. Friday.
