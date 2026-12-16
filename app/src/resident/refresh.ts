// Platform-aware refresh subscriptions. React Native defines `window` without DOM listeners,
// so DOM events are web-only and native uses AppState instead.

export interface RefreshWindowLike {
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

export interface RefreshDocumentLike {
  visibilityState?: string;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

export interface AppStateLike {
  addEventListener?: (type: 'change', listener: (state: string) => void) => { remove: () => void } | undefined;
}

export function subscribeRefresh(options: {
  platform: string;
  win?: RefreshWindowLike | null;
  doc?: RefreshDocumentLike | null;
  appState?: AppStateLike | null;
  refresh: () => void;
}): () => void {
  const { platform, win, doc, appState, refresh } = options;
  if (platform === 'web') {
    const focus = () => {
      if (!doc || doc.visibilityState === undefined || doc.visibilityState === 'visible') refresh();
    };
    let windowListening = false;
    let documentListening = false;
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('focus', focus);
      windowListening = true;
    }
    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('visibilitychange', focus);
      documentListening = true;
    }
    return () => {
      if (windowListening) win?.removeEventListener?.('focus', focus);
      if (documentListening) doc?.removeEventListener?.('visibilitychange', focus);
    };
  }
  const subscription = appState?.addEventListener?.('change', (state) => {
    if (state === 'active') refresh();
  });
  return () => { subscription?.remove(); };
}
