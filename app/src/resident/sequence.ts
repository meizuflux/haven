/** Issue monotonically increasing request tickets so stale responses can be ignored. */
export function createRequestSequencer() {
  let current = 0;
  return {
    begin() {
      const id = ++current;
      return { id, isCurrent: () => id === current };
    },
    isCurrent(id: number) {
      return id === current;
    },
  };
}
