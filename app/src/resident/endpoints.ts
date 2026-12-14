// Relative API paths used by the resident app. Keeping them in one place makes the live and demo
// transports share exactly the same routes; the demo client adds the resident prefix once.
const enc = encodeURIComponent;

export const residentEndpoints = {
  me: '/api/me',
  disasters: '/api/disasters',
  families: '/api/families',
  family: (familyId: string) => `/api/families/${enc(familyId)}`,
  plan: (familyId: string) => `/api/families/${enc(familyId)}/plan`,
  generatePlan: (familyId: string) => `/api/families/${enc(familyId)}/plan/generate`,
  reports: (familyId: string) => `/api/families/${enc(familyId)}/reports`,
  shelters: (disasterId: string) => `/api/shelters?disaster_id=${enc(disasterId)}`,
  updates: (disasterId: string) => `/api/disasters/${enc(disasterId)}/updates`,
  hurricane: (disasterId: string) => `/api/disasters/${enc(disasterId)}/hurricane`,
};
