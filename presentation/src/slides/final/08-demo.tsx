import { Item, Stagger } from '../../deck'
import { SlideDef, windowFromNotes } from '../types'

const notes = `Demo, four minutes. Live: the commit diff, the run in Gitea Actions, the alert in Wazuh, the red run from history, the green check. If the lab or the network fails, play the recording on this slide (public/demo.mp4).`

/* True when presentation/public/demo.mp4 exists (checked in vite.config.ts at build / dev-server start). */
const hasVideo = __DEMO_VIDEO__

function Demo() {
  return (
    <div className="content">
      <Stagger>
        <Item className="eyebrow">DEMO</Item>
        <Item>
          <h1 className="headline">
            Commit, attack, <em>alert</em>
          </h1>
        </Item>
        <Item>
          {hasVideo ? (
            <video className="fin-demo-video" src="/demo.mp4" controls preload="metadata" />
          ) : (
            <div className="box fin-demo-placeholder">
              <div className="fin-demo-live">Live demo</div>
              <div className="label">Gitea Actions / Wazuh dashboard</div>
            </div>
          )}
        </Item>
      </Stagger>
    </div>
  )
}

export const demo: SlideDef = {
  id: 'demo',
  section: 'demo',
  fragments: 0,
  notes,
  timeWindow: windowFromNotes(notes),
  Component: Demo,
}
