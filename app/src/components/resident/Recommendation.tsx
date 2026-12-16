// The main card: where to go, why it fits, availability, unresolved items, and one next action.
// "Recommended", "availability reported", and "placement confirmed" stay separate statements.
// The coordination plan's own reason, instructions and alerts are shown as guidance, not as proof
// that the shelter is suitable.
import React from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { type } from '../../constants/theme';
import { distanceKm } from '../../resident/api';
import { availabilityReport, describePlacement } from '../../resident/rules';
import { ago, clock } from '../../resident/time';
import type { Household, Recommendation as Rec, ShelterAssessment } from '../../resident/types';
import { Icon } from './Icon';
import { Action, InlineNotice, LinkButton, Mono, StatusLabel, useDash } from './parts';
import { NEED_VISUAL, NeedBadge, ShelterArt, Stat } from './visuals';

export const km = (h: Household, a: ShelterAssessment) => `${distanceKm(h.location, a.shelter).toFixed(1)} km`;

export function Recommendation({ rec, household, now, updating, lastChange, lastChangeAt, onDismissChange, onEditNeeds, onMessage, onAssistance }: {
  rec: Rec; household: Household; now: number; updating: boolean; lastChange: string[]; lastChangeAt?: number | null;
  onDismissChange?: () => void;
  onEditNeeds?: () => void; onMessage: () => void; onAssistance?: (kind: 'transport' | 'other') => void;
}) {
  const { c, s } = useDash();

  if (updating) {
    return (
      <View style={[s.panel, { minHeight: 280, alignItems: 'center', justifyContent: 'center', gap: 12 }]} accessibilityLiveRegion="polite" aria-live="polite">
        <ActivityIndicator color={c.green} size="large" />
        <Text style={s.h3}>Updating recommendation…</Text>
        <Text style={s.secondary}>Rechecking shelters for your household</Text>
      </View>
    );
  }

  const changed = lastChange.length > 0 && (
    <InlineNotice tone="primary" icon="refresh-cw" title="What changed"
      action={onDismissChange ? <LinkButton title="Dismiss" icon="check" tone="neutral" onPress={onDismissChange} /> : undefined}>
      <View style={{ gap: 4 }}>
        {lastChange.map((line) => <Text key={line} style={s.noticeBody}>{line}</Text>)}
        <Mono>Updated {clock(lastChangeAt ?? now)}</Mono>
      </View>
    </InlineNotice>
  );

  if (!rec.destination || rec.status === 'none') {
    return <View style={{ gap: 16 }}>{changed}<NoDestination rec={rec} onMessage={onMessage} onEditNeeds={onEditNeeds} onAssistance={onAssistance} /></View>;
  }

  if (rec.status === 'unverified') {
    return <View style={{ gap: 16 }}>{changed}<AssignedWithWarnings rec={rec} household={household} now={now} onMessage={onMessage} onEditNeeds={onEditNeeds} onAssistance={onAssistance} /></View>;
  }

  const d = rec.destination;
  return (
    <View style={{ gap: 16 }} accessibilityLiveRegion="polite" aria-live="polite">
      {changed}
      <View style={[s.panel, { padding: 0, gap: 0, overflow: 'hidden' }]}>
        <View style={{ backgroundColor: c.greenLight, paddingHorizontal: 20, paddingTop: 14, paddingBottom: 16, gap: 8 }}>
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'center', backgroundColor: c.surface, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 }}>
              <Icon name="compass" size={14} color={c.green} />
              <Text style={{ fontFamily: type.semibold, fontSize: 13, color: c.green }}>Recommended for you</Text>
            </View>
            <ShelterArt width={92} />
          </View>
          <Text accessibilityRole="header" aria-level={2} style={[s.destination, { fontSize: 26, lineHeight: 32 }]}>{d.shelter.name}</Text>
          <Text style={[s.secondary, { color: c.text }]}>{d.shelter.address}</Text>
        </View>

        <View style={{ padding: 20, gap: 20 }}>
          <AssessmentStats assessment={d} household={household} />

          <View style={{ gap: 12 }}>
            <Text style={s.secondary}>The coordination plan recommends this shelter for your household.</Text>
            <Checks assessment={d} />
          </View>

          <PlanGuidance rec={rec} />
          <Freshness assessment={d} now={now} reserved={rec.reserved} placement={rec.placement} recommended />
          <Unknowns rec={rec} assessment={d} onEditNeeds={onEditNeeds} />
          <PlanActions onMessage={onMessage} onEditNeeds={onEditNeeds} onAssistance={onAssistance} />
        </View>
      </View>
    </View>
  );
}

/** A plan-assigned shelter that still has warnings: keep the real destination and say what is not confirmed. */
function AssignedWithWarnings({ rec, household, now, onMessage, onEditNeeds, onAssistance }: {
  rec: Rec; household: Household; now: number; onMessage: () => void; onEditNeeds?: () => void;
  onAssistance?: (kind: 'transport' | 'other') => void;
}) {
  const { c, s } = useDash();
  const d = rec.destination;
  if (!d) return null;
  const alertCount = rec.guidance.alerts.length;
  const critical = rec.guidance.alerts.some((a) => a.severity === 'critical');
  const described = describePlacement(rec.placement, rec.reserved, false);
  const placement = described.label;
  const explanation = `${described.explanation}${alertCount > 0
    ? ` ${critical ? 'A critical plan warning' : 'A plan warning'} is shown below.`
    : ''}`;
  const noticeTone = critical || described.tone === 'critical' ? 'critical' : 'attention';
  return (
    <View style={{ gap: 16 }} accessibilityLiveRegion="polite" aria-live="polite">
      <View style={[s.panel, { padding: 0, gap: 0, overflow: 'hidden', borderColor: c.amber }]}>
        <View style={{ backgroundColor: c.amberLight, paddingHorizontal: 20, paddingTop: 14, paddingBottom: 16, gap: 8 }}>
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'center', backgroundColor: c.surface, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 }}>
              <Icon name="alert-triangle" size={14} color={c.amber} />
              <Text style={{ fontFamily: type.semibold, fontSize: 13, color: c.amber }}>Assigned shelter · needs confirmation</Text>
            </View>
            <ShelterArt width={92} />
          </View>
          <Text accessibilityRole="header" aria-level={2} style={[s.destination, { fontSize: 26, lineHeight: 32 }]}>{d.shelter.name}</Text>
          <Text style={[s.secondary, { color: c.text }]}>{d.shelter.address}</Text>
        </View>

        <View style={{ padding: 20, gap: 20 }}>
          <InlineNotice tone={noticeTone} icon="alert-triangle" title={placement}>
            {explanation}
          </InlineNotice>

          <AssessmentStats assessment={d} household={household} />
          <Checks assessment={d} />
          <PlanGuidance rec={rec} />
          <Freshness assessment={d} now={now} reserved={rec.reserved} placement={rec.placement} />
          <Unknowns rec={rec} assessment={d} onEditNeeds={onEditNeeds} />

          <PlanActions onMessage={onMessage} onEditNeeds={onEditNeeds} onAssistance={onAssistance} />
        </View>
      </View>
    </View>
  );
}

/** The true no-match state: no destination was assigned, so do not imply one was selected. */
function NoDestination({ rec, onMessage, onEditNeeds, onAssistance }: {
  rec: Rec; onMessage: () => void; onEditNeeds?: () => void; onAssistance?: (kind: 'transport' | 'other') => void;
}) {
  const { c, s } = useDash();
  const critical = rec.guidance.alerts.some((a) => a.severity === 'critical');
  return (
    <View style={[s.panel, { gap: 20, borderColor: critical ? c.red : c.amber }]} accessibilityLiveRegion="polite" aria-live="polite">
      <View style={{ flexDirection: 'row', gap: 16, alignItems: 'center' }}>
        <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: critical ? c.redLight : c.amberLight, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name={critical ? 'alert-circle' : 'help-circle'} size={28} color={critical ? c.red : c.amber} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text accessibilityRole="header" aria-level={2} style={[s.destination, { fontSize: 24, lineHeight: 30 }]}>No shelter is assigned right now</Text>
          <Text style={s.secondary}>The coordination plan has not assigned a usable shelter to your household right now.</Text>
        </View>
      </View>

      <PlanGuidance rec={rec} />

      {rec.alternatives.length > 0 && (
        <View style={{ gap: 8 }}>
          <Text style={s.strong}>Shelters checked</Text>
          {rec.alternatives.map(({ assessment: a, whyNot }) => {
            const blocked = a.blockers.length > 0;
            return (
              <View key={a.shelter.id} style={{ flexDirection: 'row', gap: 12, padding: 12, borderRadius: 12, backgroundColor: c.cream }}>
                <Icon name={blocked ? 'x-circle' : 'help-circle'} size={20} color={blocked ? c.red : c.amber} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={s.strong}>{a.shelter.name}</Text>
                  <Text style={s.secondary}>{[...a.blockers, ...a.unresolved].join(' · ') || whyNot}</Text>
                </View>
              </View>
            );
          })}
        </View>
      )}

      <PlanActions onMessage={onMessage} onEditNeeds={onEditNeeds} onAssistance={onAssistance} note="Keep following official instructions." />
    </View>
  );
}

/** Shared coordination actions for both no-destination and warned-assignment states. */
function PlanActions({ onMessage, onEditNeeds, onAssistance, note }: {
  onMessage: () => void; onEditNeeds?: () => void; onAssistance?: (kind: 'transport' | 'other') => void; note?: string;
}) {
  const { s } = useDash();
  return (
    <View style={{ gap: 8 }}>
      <Action title="Message the coordination desk" icon="message-circle" onPress={onMessage} />
      {onAssistance && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Action testID="resident-request-transport" title="Request transport" icon="truck" variant="secondary" onPress={() => onAssistance('transport')} />
          <Action testID="resident-request-other" title="Other assistance" icon="life-buoy" variant="secondary" onPress={() => onAssistance('other')} />
        </View>
      )}
      {onEditNeeds && <LinkButton title="Review household needs" icon="edit-2" onPress={onEditNeeds} />}
      {note && <Text style={s.secondary}>{note}</Text>}
    </View>
  );
}

/** Backend-selected guidance. Kept visually separate from the app's own fit checks. */
function PlanGuidance({ rec }: { rec: Rec }) {
  const { c, s } = useDash();
  const { reason, instructions, alerts } = rec.guidance;
  return (
    <View style={{ gap: 10, borderTopWidth: 1, borderTopColor: c.border, paddingTop: 16 }}>
      <Text style={s.strong}>Coordination plan guidance</Text>
      {reason.length > 0 && <Text style={s.body}>{reason}</Text>}
      {alerts.map((alert, index) => (
        <InlineNotice key={`${alert.code}-${index}`} tone={alert.severity === 'critical' ? 'critical' : 'attention'}
          icon={alert.severity === 'critical' ? 'alert-circle' : 'alert-triangle'}
          title={alert.severity === 'critical' ? 'Critical plan alert' : 'Plan alert'}>
          <Text style={s.noticeBody}>{alert.message}</Text>
        </InlineNotice>
      ))}
      {instructions.length > 0 && (
        <View style={{ gap: 6 }}>
          <Text style={s.strong}>What the plan asks you to do</Text>
          {instructions.map((line) => (
            <View key={line} style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
              <Icon name="arrow-right" size={16} color={c.green} />
              <Text style={[s.noticeBody, { flex: 1 }]}>{line}</Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

function AssessmentStats({ assessment, household }: { assessment: ShelterAssessment; household: Household }) {
  const { c } = useDash();
  return (
    <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
      <Stat icon="navigation" value={km(household, assessment)} label="straight-line distance" />
      <Spaces assessment={assessment} household={household} />
      {assessment.checks.length > 0
        ? <Stat icon="check-circle" value={`${assessment.checks.filter((x) => x.state === 'confirmed').length}/${assessment.checks.length}`} label="needs confirmed" tone={c.confirmed} />
        : <Stat icon="check-circle" value="None" label="extra shelter needs" tone={c.confirmed} />}
    </View>
  );
}

function Checks({ assessment }: { assessment: ShelterAssessment }) {
  const { s } = useDash();
  if (!assessment.checks.length) return <Text style={s.secondary}>No additional shelter needs are listed for your household.</Text>;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }} accessibilityRole="list">
      {assessment.checks.map((x) => <NeedBadge key={x.requirement} glyph={NEED_VISUAL[x.requirement].glyph} label={NEED_VISUAL[x.requirement].short} state={x.state} detail={x.label} />)}
    </View>
  );
}

function Unknowns({ rec, assessment, onEditNeeds }: { rec: Rec; assessment: ShelterAssessment; onEditNeeds?: () => void }) {
  const { s } = useDash();
  const unknowns = [...rec.householdUnknowns, ...assessment.unresolved];
  if (!unknowns.length) return null;
  return (
    <InlineNotice tone="attention" icon="help-circle" title="Still unknown">
      <View style={{ gap: 2 }}>{unknowns.map((u) => <Text key={u} style={s.noticeBody}>{u}</Text>)}</View>
      {onEditNeeds && rec.householdUnknowns.length > 0 && <LinkButton title="Answer now" icon="edit-2" onPress={onEditNeeds} />}
    </InlineNotice>
  );
}

function Spaces({ assessment, household }: { assessment: ShelterAssessment; household: Household }) {
  const { c } = useDash();
  const n = assessment.shelter.spaces;
  if (assessment.spaceReserved) return <Stat icon="check-circle" value="Reserved" label="space in plan" tone={c.confirmed} />;
  if (n === null) return <Stat icon="help-circle" value="?" label="spaces not reported" tone={c.amber} />;
  if (n === 0) return <Stat icon="x-circle" value="Full" label="reported" tone={c.red} />;
  const short = n < household.adults + household.children;
  return <Stat icon="users" value={String(n)} label={short ? 'spaces · too few' : n < 10 ? 'spaces · limited' : 'spaces reported'} tone={short ? c.red : n < 10 ? c.amber : c.green} />;
}

/** When availability was reported, and what the plan does (and does not) confirm about the placement. */
function Freshness({ assessment, now, reserved, placement, recommended = false }: {
  assessment: ShelterAssessment; now: number; reserved: boolean; placement: Rec['placement']; recommended?: boolean;
}) {
  const { s } = useDash();
  const report = availabilityReport(assessment, now);
  const described = describePlacement(placement, reserved, recommended);
  const spaceTone = described.tone === 'confirmed' ? 'confirmed' : described.tone;
  return (
    <View style={{ gap: 4 }}>
      {report && (
        <StatusLabel tone={report.stale ? 'attention' : 'neutral'} icon="clock">
          Availability reported {clock(report.at)} ({ago(now, report.at)}){report.stale ? ' · may be out of date' : ''}
        </StatusLabel>
      )}
      <StatusLabel testID="resident-placement-status" tone={described.tone} icon={described.tone === 'confirmed' ? 'check-circle' : described.tone === 'critical' ? 'alert-circle' : 'info'}>
        {described.label}
      </StatusLabel>
      <StatusLabel testID="resident-space-status" tone={spaceTone} icon={spaceTone === 'confirmed' ? 'check-circle' : 'info'}>
        {described.space}
      </StatusLabel>
      {report?.stale && <Text style={[s.secondary, { paddingLeft: 24 }]}>Check again before you leave.</Text>}
    </View>
  );
}
