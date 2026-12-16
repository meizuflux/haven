// The household: members and needs as a simple list, matched against the destination, plus the form
// used to edit them (inline on the Household tab, or in a sheet for first-time setup).
import React, { useEffect, useRef, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { type } from '../../constants/theme';
import type { Answer, Household, Recommendation, Requirement } from '../../resident/types';
import { Icon } from './Icon';
import { Action, Heading, InlineNotice, LinkButton, useDash } from './parts';
import { Glyph, type GlyphName } from './visuals';

export function HouseholdFit({ household, rec, onEdit, heading }: { household: Household; rec: Recommendation; onEdit?: () => void; heading: string }) {
  const { c, s } = useDash();
  const checks = rec.destination?.checks ?? [];
  const answer = (a: Answer) => (a === 'yes' ? 'Needed' : 'Not sure');
  const needed = (value: boolean | null) => value === null ? 'Unknown' : value ? 'Needed' : 'Not needed';
  // An unanswered pickup question is pending, not a request and not a confirmed "no".
  const pickup = household.pickupRequired === null ? 'Pending' : household.pickupRequired ? 'Needed' : 'Not needed';
  const mobility = household.mobility === null ? 'Unknown' : household.mobility === 'wheelchair' ? 'Wheelchair' : household.mobility === 'assisted' ? 'Assisted' : 'Independent';
  const pets = household.petCount === null
    ? (household.structured ? 'Unknown' : 'Yes')
    : household.petCount === 0 ? 'None' : String(household.petCount);
  const tiles: { key: string; glyph: GlyphName; value: string; label: string; requirement?: Requirement }[] = [
    { key: 'adults', glyph: 'adult', value: String(household.adults), label: household.adults === 1 ? 'Adult' : 'Adults' },
    ...(household.children > 0 ? [{ key: 'children', glyph: 'child' as const, value: String(household.children), label: household.children === 1 ? 'Child' : 'Children', requirement: 'children' as const }] : []),
    ...((household.structured || household.pets) ? [{ key: 'pets', glyph: 'paw' as const, value: pets, label: household.petCount === 1 ? 'Pet' : 'Pets',
      requirement: (household.petCount !== null && household.petCount > 0) || (!household.structured && household.pets) ? 'pets' as const : undefined }] : []),
    ...(household.structured
      ? [{ key: 'mobility', glyph: 'wheelchair' as const, value: mobility, label: 'Mobility support' }]
      : household.wheelchairEntrance !== 'no'
        ? [{ key: 'wheel', glyph: 'wheelchair' as const, value: answer(household.wheelchairEntrance), label: 'Step-free entry', requirement: 'wheelchairEntrance' as const }]
        : []),
    ...(household.structured
      ? [{ key: 'stepfree', glyph: 'wheelchair' as const, value: needed(household.stepFreeAccess), label: 'Step-free access',
        requirement: household.stepFreeAccess !== false || household.mobility === 'wheelchair' || household.wheelchairEntrance !== 'no' ? 'wheelchairEntrance' as const : undefined }]
      : []),
    ...(household.structured
      ? [{ key: 'power', glyph: 'power' as const, value: needed(household.equipmentPower), label: 'Equipment power',
        requirement: household.equipmentPower !== false ? 'poweredEquipment' as const : undefined }]
      : household.poweredEquipment !== 'no'
        ? [{ key: 'power', glyph: 'power' as const, value: answer(household.poweredEquipment), label: 'Backup power', requirement: 'poweredEquipment' as const }]
        : []),
    ...(household.structured
      ? [{ key: 'refrigeration', glyph: 'refrigeration' as const, value: needed(household.refrigeration), label: 'Refrigeration',
        requirement: household.refrigeration !== false ? 'refrigeration' as const : undefined }]
      : []),
    ...(household.structured
      ? [{ key: 'pickup', glyph: 'pickup' as const, value: pickup, label: 'Pickup assistance' }]
      : []),
    { key: 'car', glyph: 'car', value: household.vehicle === 'yes' ? 'Yes' : household.vehicle === 'no' ? 'No' : 'Not sure', label: 'Vehicle' },
  ];

  return (
    <View style={s.section}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <Heading>{heading}</Heading>
        {onEdit && <LinkButton testID="resident-household-edit" title="Edit" icon="edit-2" onPress={onEdit} />}
      </View>
      <View style={[s.panel, { paddingVertical: 0 }]} accessibilityRole="list">
        {tiles.map((tile, index) => {
          const check = tile.requirement ? checks.find((x) => x.requirement === tile.requirement) : undefined;
          const tone = !check ? null : check.state === 'confirmed' ? c.confirmed : check.state === 'unknown' ? c.amber : c.red;
          const word = !check ? null : check.state === 'confirmed' ? 'Confirmed' : check.state === 'unknown' ? 'Unconfirmed' : 'Not available';
          return (
            <View key={tile.key} accessible accessibilityLabel={`${tile.label}: ${tile.value}${check ? `. ${check.label}` : ''}`}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14,
                borderTopWidth: index === 0 ? 0 : 1, borderTopColor: c.border }}>
              <Glyph name={tile.glyph} size={22} color={c.green} />
              <View style={{ flex: 1, gap: 4 }}>
                <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 12 }}>
                  <Text style={[s.strong, { flex: 1 }]}>{tile.label}</Text>
                  <Text style={s.secondary}>{tile.value}</Text>
                </View>
                {check && tone && (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    <Icon name={check.state === 'confirmed' ? 'check-circle' : check.state === 'unknown' ? 'help-circle' : 'x-circle'} size={14} color={tone} />
                    <Text style={{ fontFamily: type.family, fontSize: 13, color: tone, flexShrink: 1 }}>{word}</Text>
                  </View>
                )}
              </View>
            </View>
          );
        })}
      </View>
      <Text style={s.secondary}>{household.location.label}</Text>
    </View>
  );
}

const ANSWERS: { value: Answer; label: string }[] = [
  { value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }, { value: 'unknown', label: 'Not sure' },
];

function Choice<T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (a: T) => void; options: { value: T; label: string }[] }) {
  const { c, s } = useDash();
  return (
    <View style={{ gap: 8 }} role="radiogroup" aria-label={label}>
      <Text style={s.strong}>{label}</Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {options.map((a) => {
          const on = a.value === value;
          return (
            <Pressable key={a.value} role="radio" accessibilityRole="radio" aria-checked={on} accessibilityState={{ checked: on }}
              accessibilityLabel={`${label}: ${a.label}`} onPress={() => onChange(a.value)}
              style={({ pressed }) => [{ flex: 1, minHeight: 44, borderRadius: 10, borderWidth: on ? 2 : 1, borderColor: on ? c.green : c.fieldBorder,
                backgroundColor: on ? c.greenLight : c.surface, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 }, pressed && { opacity: 0.7 }]}>
              {on && <Icon name="check" size={16} color={c.green} />}
              <Text style={{ fontFamily: on ? type.semibold : type.medium, fontSize: 15, color: on ? c.green : c.text }}>{a.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function Count({ label, value, min = 0, max = 20, onChange }: { label: string; value: number; min?: number; max?: number; onChange: (n: number) => void }) {
  const { c, s } = useDash();
  const button = (delta: number, icon: 'minus' | 'plus', disabled: boolean) => (
    <Pressable accessibilityRole="button" accessibilityLabel={`${delta < 0 ? 'Fewer' : 'More'} ${label.toLowerCase()}`} disabled={disabled}
      onPress={() => onChange(value + delta)}
      style={({ pressed }) => [{ width: 44, height: 44, borderRadius: 10, borderWidth: 1, borderColor: c.fieldBorder, alignItems: 'center', justifyContent: 'center' }, (pressed || disabled) && { opacity: 0.4 }]}>
      <Icon name={icon} size={18} color={c.ink} />
    </Pressable>
  );
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
      <Text style={s.strong}>{label}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        {button(-1, 'minus', value <= min)}
        <Text style={[s.strong, { minWidth: 20, textAlign: 'center', fontVariant: ['tabular-nums'] }]} aria-live="polite">{value}</Text>
        {button(1, 'plus', value >= max)}
      </View>
    </View>
  );
}

function TriState({ label, value, onChange }: { label: string; value: boolean | null; onChange: (value: boolean | null) => void }) {
  return (
    <Choice label={label} value={value === null ? 'unknown' : value ? 'yes' : 'no'}
      onChange={(v) => onChange(v === 'unknown' ? null : v === 'yes')}
      options={[{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }, { value: 'unknown', label: 'Unknown' }]} />
  );
}

function PetField({ value, onChange }: { value: number | null; onChange: (value: number | null) => void }) {
  const mode = value === null ? 'unknown' : value > 0 ? 'yes' : 'no';
  return (
    <>
      <Choice label="Are pets coming with you?" value={mode}
        onChange={(v) => onChange(v === 'unknown' ? null : v === 'yes' ? Math.max(1, value ?? 1) : 0)}
        options={[{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }, { value: 'unknown', label: 'Unknown' }]} />
      {mode === 'yes' && <Count label="Number of pets" value={value ?? 1} min={1} max={20} onChange={onChange} />}
    </>
  );
}

/** The household questions. The caller owns the draft, so answers survive a failed save. */
export function NeedsFields({ draft, setDraft }: { draft: Household; setDraft: React.Dispatch<React.SetStateAction<Household>> }) {
  const { s } = useDash();
  const structuredKeys: (keyof Household)[] = ['mobility', 'stepFreeAccess', 'equipmentPower', 'refrigeration', 'pickupRequired', 'petCount'];
  const set = <K extends keyof Household>(key: K, value: Household[K]) => setDraft((d) => ({
    ...d,
    [key]: value,
    // Editing any structured planning control explicitly opts this profile into structured mode.
    ...(structuredKeys.includes(key) ? { structured: true } : {}),
  }));
  return (
    <>
      <Text style={s.secondary}>Not sure? That’s fine. We’ll show what’s still unknown.</Text>
      <View style={{ gap: 12 }}>
        <Count label="Adults" value={draft.adults} min={1} onChange={(n) => set('adults', n)} />
        <Count label="Children" value={draft.children} onChange={(n) => set('children', n)} />
      </View>
      <Choice label="Mobility support" value={draft.mobility ?? 'unknown'} onChange={(v) => set('mobility', v === 'unknown' ? null : v as Household['mobility'])}
        options={[{ value: 'unknown', label: 'Unknown' }, { value: 'independent', label: 'Independent' }, { value: 'assisted', label: 'Assisted' }, { value: 'wheelchair', label: 'Wheelchair' }]} />
      <TriState label="Is step-free access needed?" value={draft.stepFreeAccess} onChange={(v) => set('stepFreeAccess', v)} />
      <TriState label="Does essential equipment need power?" value={draft.equipmentPower} onChange={(v) => set('equipmentPower', v)} />
      <TriState label="Is refrigeration needed?" value={draft.refrigeration} onChange={(v) => set('refrigeration', v)} />
      <TriState label="Is pickup assistance needed?" value={draft.pickupRequired} onChange={(v) => set('pickupRequired', v)} />
      <PetField value={draft.petCount} onChange={(n) => { set('petCount', n); setDraft((d) => ({ ...d, pets: (n ?? 0) > 0 })); }} />
      <Choice label="Do you have a vehicle you can use?" value={draft.vehicle} onChange={(v) => set('vehicle', v)} options={ANSWERS} />
    </>
  );
}

/** First-time household setup in a sheet. Answers are kept if saving fails. */
export function SetupSheet({ visible, household, onSave, onSignOut, error, isDemo = false, onClose }: {
  visible: boolean; household: Household; onSave: (h: Household) => void; onSignOut: () => void; error: string | null; isDemo?: boolean; onClose?: () => void;
}) {
  const { c, s } = useDash();
  const insets = useSafeAreaInsets();
  const [draft, setDraft] = useState(household);
  const dialog = useRef<View>(null);
  useEffect(() => { if (visible) setDraft(household); }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!visible) return;
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const node = dialog.current as unknown as HTMLElement | null;
    const focusable = () => (node
      ? Array.from(node.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [role="button"], [role="radio"], [tabindex]:not([tabindex="-1"])'))
        .filter((el) => !el.hasAttribute('disabled') && el.getAttribute('aria-disabled') !== 'true')
      : []);
    const previous = document.activeElement as HTMLElement | null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose?.();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusable();
      if (!items.length) { event.preventDefault(); return; }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey && (active === first || !node?.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    const timer = setTimeout(() => focusable()[0]?.focus(), 0);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('keydown', onKeyDown);
      previous?.focus?.();
    };
  }, [visible, onClose]);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={() => { onClose?.(); }}>
      <View style={{ flex: 1, backgroundColor: 'rgba(20,45,66,0.45)', alignItems: 'center', justifyContent: 'flex-end', paddingTop: insets.top }}>
        <View ref={dialog} role="dialog" aria-modal aria-label="Set up your household"
          style={{ width: '100%', maxWidth: 480, maxHeight: '92%', backgroundColor: c.surface, borderTopLeftRadius: 16, borderTopRightRadius: 16 }}>
          <View style={{ padding: 20, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: c.border }}>
            <Text accessibilityRole="header" aria-level={2} style={s.h2}>Set up your household</Text>
          </View>
          <ScrollView contentContainerStyle={{ padding: 20, gap: 20 }} keyboardShouldPersistTaps="handled">
            <NeedsFields draft={draft} setDraft={setDraft} />
            {error && <InlineNotice tone="critical" icon="alert-circle" title="Not saved">{error}</InlineNotice>}
          </ScrollView>
          <View style={{ padding: 20, paddingTop: 12, paddingBottom: Math.max(20, insets.bottom + 12), gap: 4, borderTopWidth: 1, borderTopColor: c.border }}>
            <Action testID="resident-household-create" title="Create household" icon="check" onPress={() => onSave(draft)} />
            <LinkButton title={isDemo ? 'Reset demo' : 'Sign out'} icon={isDemo ? 'rotate-cw' : 'log-out'} tone="neutral" onPress={onSignOut} />
          </View>
        </View>
      </View>
    </Modal>
  );
}
