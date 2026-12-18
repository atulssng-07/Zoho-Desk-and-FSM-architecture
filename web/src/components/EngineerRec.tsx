/** Smart Engineer Recommendation: one card per engineer, the same on every assignment screen. */
import { useState } from 'react';
import { Link } from 'react-router';
import type { RecommendationInfo, Suggestion } from '../api';
import { useCan } from '../App';

const MATCH_CLS: Record<Suggestion['match'], string> = { Exact: 'rm-exact', Related: 'rm-related', Category: 'rm-cat', None: 'rm-none', Unknown: 'rm-unknown' };
const AV_CLS: Record<Suggestion['availability'], string> = { Available: 'ra-ok', 'Limited Availability': 'ra-limited', Busy: 'ra-bad', 'Fully Assigned': 'ra-bad', 'On Leave': 'ra-off', 'Not Available': 'ra-off' };
const quality = (e: Suggestion) => (e.match === 'Exact' && e.eligible ? 'Excellent' : e.match === 'Related' && e.eligible ? 'Good' : e.match === 'Category' && e.qualified ? 'Partial' : e.match === 'Unknown' ? 'Skills not set' : 'Not qualified');

export function RecHeader({ info }: { info: RecommendationInfo | undefined }) {
  if (!info) return null;
  const r = info.required;
  return (
    <div className="rec-head">
      <div>
        <b>Smart Engineer Recommendations</b>
        <div className="small muted">Engineers suggested based on technical skills and availability.</div>
      </div>
      <div className="small rec-need">
        {r.missing ? (
          <span className="tone-warn">Skill information missing: no skill is linked to {r.category}{r.subcategory ? ` › ${r.subcategory}` : ''} (Settings → Work Order Categories).</span>
        ) : (
          <>
            Needs: <b>{r.subSkill ?? r.categorySkill}</b>
            {r.subSkill && r.categorySkill && r.subSkill !== r.categorySkill && <span className="muted"> (category: {r.categorySkill})</span>}
            {r.related.length > 0 && <span className="muted"> · related: {r.related.join(', ')}</span>}
            {!r.subSkill && r.subcategory && <span className="tone-warn"> · {r.subcategory} has no skill linked</span>}
          </>
        )}
        {!info.enabled && <div className="tone-warn">Recommendations are switched off (Settings → Engineer Recommendation).</div>}
      </div>
    </div>
  );
}

export function RecCard({ e, onPick, picked, pickLabel = '+ Assign', disabled, enabled = true }: { e: Suggestion; onPick?: () => void; picked?: boolean; pickLabel?: string; disabled?: boolean; enabled?: boolean }) {
  const [why, setWhy] = useState(false);
  const canSeeEngineer = useCan('Engineer', 'read');
  return (
    <li className={`rec-card${e.recommended ? ' is-rec' : ''}${e.eligible ? '' : ' not-eligible'}`}>
      <div className="rec-main">
        <div className="rec-title">
          <b>{e.name}</b>
          {e.designation && <span className="muted small"> {e.designation}</span>}
          {enabled && <span className={`rec-match ${MATCH_CLS[e.match]}`}>{quality(e)}</span>}
          {e.recommended && <span className="rec-badge">★ Recommended</span>}
        </div>
        <div className="rec-facts small">
          <span>{e.matchedSkill ? `${e.matchedSkill.name} – ${e.matchedSkill.levelLabel}${e.matchedSkill.certified ? ' ✓cert' : ''}` : e.matchLabel}</span>
          <span className={`rec-av ${AV_CLS[e.availability]}`}>{e.availability}</span>
          <span>
            {e.jobs}/{e.maxJobsPerDay} jobs
          </span>
          <span className={e.sameZone ? 'tone-good' : 'muted'}>{e.sameZone ? `${e.zone} ✓` : e.zone}</span>
          {!e.canLead && <span className="muted">helper only</span>}
        </div>
        {why && (
          <div className="rec-why small">
            {e.reasons.length > 0 && (
              <ul className="rec-good">
                {e.reasons.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            )}
            {e.cautions.length > 0 && (
              <ul className="rec-bad">
                {e.cautions.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            )}
            {enabled && (
              <div className="muted">
                Points: skill {e.points.skill} · level {e.points.level} · experience {e.points.experience} · availability {e.points.availability} · workload {e.points.workload} · zone {e.points.zone}
              </div>
            )}
            {canSeeEngineer && <Link to={`/engineers/${e.id}/edit`} target="_blank">View profile ↗</Link>}
          </div>
        )}
      </div>
      <div className="rec-side">
        {enabled && (
          <div className="rec-score" title="Recommendation score out of 100">
            <b>{e.score}</b>
            <span>/100</span>
          </div>
        )}
        <button type="button" className="link-btn small" onClick={() => setWhy((x) => !x)} aria-expanded={why}>
          {why ? 'Hide' : 'Why?'}
        </button>
        {onPick && (
          <button type="button" className={`btn btn-small${e.recommended ? '' : ' btn-secondary'}`} disabled={disabled || picked} onClick={onPick}>
            {picked ? 'Selected' : pickLabel}
          </button>
        )}
      </div>
    </li>
  );
}
