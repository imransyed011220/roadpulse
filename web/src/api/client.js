import axios from "axios";

const API_BASE_URL = (
  import.meta.env.VITE_API_URL || "http://127.0.0.1:8000"
).replace(/\/+$/, "");

export const AUTH_TOKEN_KEY = "roadpulse_token";
export const AUTH_USER_KEY = "roadpulse_user";

export function getStoredAuth() {
  try {
    const token = localStorage.getItem(AUTH_TOKEN_KEY);
    const rawUser = localStorage.getItem(AUTH_USER_KEY);
    const user = rawUser ? JSON.parse(rawUser) : null;
    return { token: token || null, user };
  } catch {
    return { token: null, user: null };
  }
}

export function storeAuth(token, user) {
  try {
    if (token) {
      localStorage.setItem(AUTH_TOKEN_KEY, token);
    }
    if (user) {
      localStorage.setItem(AUTH_USER_KEY, JSON.stringify(user));
    }
  } catch {
    // ignore storage quota errors
  }
}

export function clearStoredAuth() {
  try {
    localStorage.removeItem(AUTH_TOKEN_KEY);
    localStorage.removeItem(AUTH_USER_KEY);
  } catch {
    // ignore storage errors
  }
}

const apiClient = axios.create({
  baseURL: API_BASE_URL,
  timeout: 65000, // Allow Render free-tier cold start (~40-50s)
  headers: {
    Accept: "application/json",
  },
});

// Automatically attach Bearer token from localStorage when available
apiClient.interceptors.request.use((config) => {
  try {
    const token = localStorage.getItem(AUTH_TOKEN_KEY);
    if (token) {
      config.headers = config.headers || {};
      config.headers.Authorization = `Bearer ${token}`;
    }
  } catch {
    // ignore
  }
  return config;
});

/* -------------------------------------------------------------------------- */
/* Auth                                                                       */
/* -------------------------------------------------------------------------- */

export async function loginUser({ email, password }) {
  const { data } = await apiClient.post("/api/auth/login", { email, password });
  return data;
}

export async function registerUser({ name, email, password, role = "user" }) {
  const { data } = await apiClient.post("/api/auth/register", {
    name,
    email,
    password,
    role,
  });
  return data;
}

export async function getCurrentUser() {
  const { data } = await apiClient.get("/api/auth/me");
  return data;
}

/* -------------------------------------------------------------------------- */
/* Health & Analytics                                                         */
/* -------------------------------------------------------------------------- */

export async function getHealth() {
  const { data } = await apiClient.get("/api/health");
  return data;
}

export async function getAnalyticsOverview() {
  const { data } = await apiClient.get("/api/analytics/overview");
  return data;
}

export async function getAdminSystemStatus() {
  const { data } = await apiClient.get("/api/admin/system-status");
  return data;
}

export async function cleanupRawBatches() {
  const { data } = await apiClient.post("/api/admin/cleanup-raw");
  return data;
}

/* -------------------------------------------------------------------------- */
/* Segments, Defects, Priority                                                */
/* -------------------------------------------------------------------------- */

export async function getSegments(params = {}) {
  const cleanParams = Object.fromEntries(
    Object.entries(params).filter(
      ([, v]) => v !== undefined && v !== null && v !== ""
    )
  );
  const { data } = await apiClient.get("/api/segments", {
    params: { limit: 1000, ...cleanParams },
  });
  return data;
}

export async function getSegmentHistory(segmentId) {
  const { data } = await apiClient.get(
    `/api/segments/${encodeURIComponent(segmentId)}/history`
  );
  return data;
}

export async function updateSegmentMaintenance(segmentId, payload) {
  const { data } = await apiClient.patch(
    `/api/segments/${encodeURIComponent(segmentId)}/maintenance`,
    payload
  );
  return data;
}

export async function getDefects(params = {}) {
  const cleanParams = Object.fromEntries(
    Object.entries(params).filter(
      ([, v]) => v !== undefined && v !== null && v !== ""
    )
  );
  const { data } = await apiClient.get("/api/defects", { params: cleanParams });
  return data;
}

export async function getPriorityRoads(params = {}) {
  const cleanParams = Object.fromEntries(
    Object.entries(params).filter(
      ([, v]) => v !== undefined && v !== null && v !== ""
    )
  );
  const { data } = await apiClient.get("/api/priority", { params: cleanParams });
  return data;
}

/* -------------------------------------------------------------------------- */
/* Journeys                                                                   */
/* -------------------------------------------------------------------------- */

export async function getJourneys(params = {}) {
  const { data } = await apiClient.get("/api/journeys", { params });
  return data;
}

export async function getJourneyDetail(journeyId) {
  const { data } = await apiClient.get(
    `/api/journeys/${encodeURIComponent(journeyId)}`
  );
  return data;
}

export async function deleteJourney(journeyId) {
  const { data } = await apiClient.delete(
    `/api/journeys/${encodeURIComponent(journeyId)}`
  );
  return data;
}

/* -------------------------------------------------------------------------- */
/* Free OSM Geocoding (Nominatim)                                             */
/* -------------------------------------------------------------------------- */

export async function searchLocationNominatim(query) {
  const trimmed = String(query || "").trim();
  if (!trimmed) return [];
  const { data } = await axios.get(
    "https://nominatim.openstreetmap.org/search",
    {
      params: {
        format: "json",
        limit: 5,
        q: trimmed,
      },
      timeout: 10000,
    }
  );
  return Array.isArray(data) ? data : [];
}

export { API_BASE_URL, apiClient };
