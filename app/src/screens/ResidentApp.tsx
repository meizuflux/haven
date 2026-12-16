// The resident app shell: a top bar, one pane per tab, and a bottom tab bar. On the web it is a
// phone-width column; on a device it fills the screen.
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { SetupSheet } from '../components/resident/Household';
import { Frame, TopBar } from '../components/resident/TopBar';
import { Icon, type IconName } from '../components/resident/Icon';
import { ConnectionBanner } from '../components/resident/Notices';
import { HouseholdPane, MessagesPane, PlanPane, PreparePane, UpdatesPane } from '../components/resident/Panes';
import { Action, InlineNotice, LinkButton, useDash } from '../components/resident/parts';
import { Composer } from '../components/resident/Updates';
import { type } from '../constants/theme';
import { useAuth } from '../hooks/useAuth';
import { useResident } from '../resident/provider';
import { availabilityReport } from '../resident/rules';
import type { Household } from '../resident/types';

type Tab = 'plan' | 'prepare' | 'updates' | 'messages' | 'household';
type Badge = { count?: number; dot?: boolean; alert?: boolean };
const TABS: { id: Tab; label: string; icon: IconName }[] = [
  { id: 'plan', label: 'Plan', icon: 'map' },
  { id: 'prepare', label: 'Prepare', icon: 'check-square' },
  { id: 'updates', label: 'Updates', icon: 'bell' },
  { id: 'messages', label: 'Messages', icon: 'message-circle' },
  { id: 'household', label: 'Household', icon: 'users' },
];

export default function ResidentApp() {
  const ctx = useResident();
  const { isDemo } = useAuth();
  if (ctx.phase === 'ready') return <Frame><Main /></Frame>;
  if (ctx.phase === 'setup') return <Frame><Setup onCreate={ctx.createHousehold} onSignOut={ctx.signOut} isDemo={isDemo} /></Frame>;
  return <Frame><Status error={ctx.phase === 'error' ? ctx.error : null} onRetry={ctx.retry} onSignOut={ctx.signOut} isDemo={isDemo} /></Frame>;
}

function Main() {
  const { c } = useDash();
  const ctx = useResident();
  const auth = useAuth();
  const [tab, setTab] = useState<Tab>('plan');
  const [editing, setEditing] = useState(false);
  const [seen, setSeen] = useState<string[]>([]);
  const ready = ctx.phase === 'ready' ? ctx : null;
  const updateIds = ready ? [...ready.view.broadcasts.map((b) => b.id), ...ready.state.notices.map((n) => n.id)] : [];
  const changeKey = ready?.view.lastChange.join('|') ?? '';
  const [seenChange, setSeenChange] = useState(changeKey);
  useEffect(() => { if (tab === 'updates') setSeen(updateIds); }, [tab, updateIds.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (tab === 'plan') setSeenChange(changeKey); }, [tab, changeKey]);
  const initialTab = useRef(true);
  useEffect(() => {
    if (initialTab.current) { initialTab.current = false; return; }
    ready?.refresh();
  }, [tab, ready?.refresh]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!ready) return null;
  const { state, view, steps, updating } = ready;

  const badges: Record<Tab, Badge> = {
    plan: { dot: changeKey !== '' && changeKey !== seenChange },
    prepare: { count: steps.filter((x) => !state.checked.includes(x.id)).length },
    updates: { count: updateIds.filter((id) => !seen.includes(id)).length },
    messages: { count: state.messages.filter((m) => m.state === 'failed').length, alert: true },
    household: {},
  };
  const rec = view.recommendation;
  const d = rec.destination;
  const availability = d ? availabilityReport(d, view.now) : null;
  const stale = state.online && !!availability?.stale;
  const editNeeds = () => { setTab('household'); setEditing(true); };
  const requestAssistance = (kind: 'transport' | 'other') => {
    ready.sendMessage(kind === 'transport'
      ? 'I need help with transportation to my assigned shelter.'
      : 'I need other assistance with my evacuation plan.');
    setTab('messages');
  };

  const panes: Record<Tab, React.ReactNode> = {
    plan: (
      <PlanPane rec={rec} household={view.household} now={view.now} updating={updating} lastChange={view.lastChange} lastChangeAt={view.lastChangeAt}
        instruction={view.instruction} onDismissChange={ready.clearLastChange}
        onEditNeeds={ready.canEditHousehold ? editNeeds : undefined} onMessage={() => setTab('messages')} onAssistance={requestAssistance} />
    ),
    prepare: <PreparePane steps={steps} checked={state.checked} onToggle={ready.toggleStep} />,
    updates: <UpdatesPane broadcasts={view.broadcasts} notices={state.notices} />,
    messages: <MessagesPane messages={state.messages} online={state.online} onSend={ready.sendMessage} />,
    household: (
      <HouseholdPane household={state.household} rec={rec} online={state.online} editing={editing} onEditing={setEditing}
        onSave={ready.saveHousehold} canEdit={ready.canEditHousehold} isDemo={ready.isDemo}
        onViewPlan={() => setTab('plan')} emergency={ready.disasterName} onSignOut={ready.signOut} />
    ),
  };

  return (
    <View style={{ flex: 1, backgroundColor: c.cream }}>
      <TopBar online={state.online} synced={ready.lastSync} />
      {auth.error ? (
        <View style={{ padding: 12 }}>
          <InlineNotice tone="critical" icon="alert-circle">{auth.error}</InlineNotice>
        </View>
      ) : null}
      <View style={{ flex: 1 }}>
        {TABS.map((t) => (
          // Panes stay mounted so drafts, scroll position and the map survive tab switches.
          <View key={t.id} role="tabpanel" aria-label={t.label} style={{ flex: 1, display: tab === t.id ? 'flex' : 'none' }}>
            <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 32, gap: 16 }} keyboardShouldPersistTaps="handled">
              <ConnectionBanner online={state.online} savedAt={state.saved?.now ?? view.now} stale={stale} staleSince={availability?.at ?? null} />
              {panes[t.id]}
            </ScrollView>
            {t.id === 'messages' && <Composer sending={state.messages.some((m) => m.state === 'sending')} onSend={(body) => ready.sendMessage(body)} />}
          </View>
        ))}
      </View>
      <TabBar tab={tab} onTab={setTab} badges={badges} />
    </View>
  );
}

function TabBar({ tab, onTab, badges }: { tab: Tab; onTab: (t: Tab) => void; badges: Record<Tab, Badge> }) {
  const { c } = useDash();
  const refs = useRef<(View | null)[]>([]);
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const cleanups: (() => void)[] = [];
    TABS.forEach((_, index) => {
      const node = refs.current[index] as unknown as HTMLElement | null;
      if (!node || typeof node.addEventListener !== 'function') return;
      const onKeyDown = (event: KeyboardEvent) => {
        let next = -1;
        if (event.key === 'ArrowRight') next = (index + 1) % TABS.length;
        else if (event.key === 'ArrowLeft') next = (index - 1 + TABS.length) % TABS.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = TABS.length - 1;
        if (next < 0) return;
        event.preventDefault();
        onTab(TABS[next]!.id);
        (refs.current[next] as unknown as HTMLElement | null)?.focus?.();
      };
      node.addEventListener('keydown', onKeyDown);
      cleanups.push(() => node.removeEventListener('keydown', onKeyDown));
    });
    return () => { for (const cleanup of cleanups) cleanup(); };
  }, [onTab]);
  return (
    <View role="tablist" aria-label="Sections" style={{ flexDirection: 'row', backgroundColor: c.surface, borderTopWidth: 1, borderTopColor: c.border, paddingTop: 6, paddingBottom: 8 }}>
      {TABS.map((t, index) => {
        const on = tab === t.id;
        const b = badges[t.id];
        const count = b.count ?? 0;
        const extra = count ? `, ${count} ${t.id === 'prepare' ? 'to do' : t.id === 'messages' ? 'not sent' : 'new'}` : b.dot ? ', changed' : '';
        return (
          <Pressable key={t.id} ref={(node) => { refs.current[index] = node; }}
            testID={`resident-tab-${t.id}`} role="tab" accessibilityRole="tab" aria-selected={on} accessibilityState={{ selected: on }}
            tabIndex={on ? 0 : -1} accessibilityLabel={t.label + extra}
            onPress={() => onTab(t.id)}
            style={({ pressed }) => [{ flex: 1, minHeight: 52, alignItems: 'center', justifyContent: 'center', gap: 3 }, pressed && { opacity: 0.6 }]}>
            <View style={{ width: 56, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? c.greenLight : 'transparent' }}>
              <Icon name={t.icon} size={21} color={on ? c.green : c.muted} />
              {count > 0 && (
                <View style={{ position: 'absolute', top: -2, right: 6, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center',
                  backgroundColor: b.alert ? c.red : t.id === 'prepare' ? c.muted : c.green }}>
                  <Text style={{ fontFamily: type.semibold, fontSize: 11, color: c.onPrimary, fontVariant: ['tabular-nums'] }}>{count}</Text>
                </View>
              )}
              {!count && b.dot && <View style={{ position: 'absolute', top: 2, right: 12, width: 10, height: 10, borderRadius: 5, backgroundColor: c.amber, borderWidth: 2, borderColor: c.surface }} />}
            </View>
            <Text style={{ fontFamily: on ? type.semibold : type.medium, fontSize: 12, color: on ? c.green : c.muted }}>{t.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function Status({ error, onRetry, onSignOut, isDemo }: { error: string | null; onRetry: () => void; onSignOut: () => void; isDemo: boolean }) {
  const { c, s } = useDash();
  const auth = useAuth();
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 16 }}>
      {auth.error ? <InlineNotice tone="critical" icon="alert-circle">{auth.error}</InlineNotice> : null}
      {error ? (
        <View style={[s.panel, { width: '100%' }]}>
          <Text accessibilityRole="header" style={s.h2}>Can’t load your plan</Text>
          <Text style={s.body}>{error}</Text>
          <Action title="Try again" icon="refresh-cw" onPress={onRetry} />
          <LinkButton title={isDemo ? 'Reset demo' : 'Sign out'} icon={isDemo ? 'rotate-cw' : 'log-out'} tone="neutral" onPress={onSignOut} />
        </View>
      ) : (
        <><ActivityIndicator color={c.green} size="large" /><Text style={s.secondary}>Loading your household plan…</Text></>
      )}
    </View>
  );
}

const NEW_HOUSEHOLD: Household = {
  id: 'new', adults: 1, children: 0, pets: false, wheelchairEntrance: 'no', poweredEquipment: 'no', vehicle: 'yes', transportHelp: 'no',
  mobility: null, stepFreeAccess: null, equipmentPower: null, refrigeration: null, pickupRequired: null, petCount: null,
  structured: true,
  location: { label: '', lat: 0, lng: 0 },
};

function Setup({ onCreate, onSignOut, isDemo }: { onCreate: (h: Household) => Promise<void>; onSignOut: () => void; isDemo: boolean }) {
  const { c, s } = useDash();
  const auth = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState(NEW_HOUSEHOLD);
  const [sheetOpen, setSheetOpen] = useState(true);
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 }}>
      {auth.error ? <InlineNotice tone="critical" icon="alert-circle">{auth.error}</InlineNotice> : null}
      <View style={[s.panel, { width: '100%' }]}>
        <Text accessibilityRole="header" style={s.h2}>Set up your household</Text>
        <Text style={s.body}>Tell us who’s with you and what you need to get a shelter recommendation.</Text>
        {busy && <ActivityIndicator color={c.green} />}
        {!busy && !sheetOpen && <Action title="Set up your household" icon="edit-2" onPress={() => setSheetOpen(true)} />}
        <LinkButton title={isDemo ? 'Reset demo' : 'Sign out'} icon={isDemo ? 'rotate-cw' : 'log-out'} tone="neutral" onPress={onSignOut} />
      </View>
      <SetupSheet visible={!busy && sheetOpen} household={draft} error={error} onSignOut={onSignOut} isDemo={isDemo}
        onClose={() => setSheetOpen(false)}
        onSave={(h) => { setDraft(h); setBusy(true); setError(null); onCreate(h).catch((e) => { setError(e instanceof Error ? e.message : 'Something went wrong'); setBusy(false); }); }} />
    </View>
  );
}
