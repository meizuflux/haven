export interface SaveHouseholdResult {
  /** True only when the refreshed plan has a newer version than before the edit. */
  planUpdated: boolean;
  /** True when the PATCH saved but the following refresh failed (for example offline). */
  refreshFailed: boolean;
}

export interface SaveNotice {
  tone: 'confirmed' | 'attention';
  title: string;
  body: string;
}

/** Copy for a completed household save. Never claims the plan updated unless a newer plan exists. */
export function householdSaveNotice(result: SaveHouseholdResult): SaveNotice {
  if (result.refreshFailed) {
    return {
      tone: 'attention',
      title: 'Saved, but the plan was not refreshed',
      body: 'Your answers were saved. We could not refresh your plan — check your connection and try again before relying on the plan shown here.',
    };
  }
  if (!result.planUpdated) {
    return {
      tone: 'confirmed',
      title: 'Saved',
      body: 'Your answers were saved. Your assigned shelter and plan did not change.',
    };
  }
  return {
    tone: 'confirmed',
    title: 'Saved',
    body: 'Your plan has been updated with these answers.',
  };
}
