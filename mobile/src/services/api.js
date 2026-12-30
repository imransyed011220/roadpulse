import { getSetting } from "./storage";

const REQUEST_TIMEOUT_MS = 20000; // 20s to tolerate mobile network + Render cold start

export class ApiError extends Error {
  constructor(message, status = 0, body = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

function normalizeBaseUrl(rawUrl) {
  return String(rawUrl || "").trim().replace(/\/+$/, "");
}

async function request(path, options = {}) {
  const {
    method = "GET",
    body = undefined,
    overrideUrl = null,
    includeAuth = true,
    timeoutMs = REQUEST_TIMEOUT_MS,
  } = options;

  const baseUrl = normalizeBaseUrl(
    overrideUrl || (await getSetting("api_url", ""))
  );
  if (!baseUrl) {
    throw new ApiError("API URL is not configured", 0);
  }

  const headers = {
    Accept: "application/json",
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (includeAuth) {
    const token = await getSetting("auth_token");
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });

    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { raw: text };
      }
    }

    if (!response.ok) {
      const detail =
        data?.detail || data?.message || `HTTP ${response.status}`;
      throw new ApiError(detail, response.status, data);
    }

    return data;
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    if (error?.name === "AbortError") {
      throw new ApiError(`Request timed out after ${timeoutMs}ms`, 0);
    }
    throw new ApiError(error?.message || "Network request failed", 0);
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function checkHealth(overrideUrl = null) {
  return request("/api/health", {
    method: "GET",
    overrideUrl,
    includeAuth: false,
  });
}

export async function registerUser({ name, email, password, role = "user" }) {
  return request("/api/auth/register", {
    method: "POST",
    body: { name, email, password, role },
    includeAuth: false,
  });
}

export async function loginUser({ email, password }) {
  return request("/api/auth/login", {
    method: "POST",
    body: { email, password },
    includeAuth: false,
  });
}

export async function startJourney({
  device_id,
  vehicle_type = "2-wheeler",
  label_mode = false,
  notes = null,
}) {
  return request("/api/journeys/start", {
    method: "POST",
    body: { device_id, vehicle_type, label_mode, notes },
  });
}

export async function uploadBatch(journeyId, { batch_id, label = null, samples }) {
  return request(`/api/journeys/${journeyId}/batches`, {
    method: "POST",
    body: { batch_id, label, samples },
  });
}

export async function stopJourney(journeyId, { notes = null } = {}) {
  return request(`/api/journeys/${journeyId}/stop`, {
    method: "POST",
    body: { notes },
  });
}

export async function listJourneys(limit = 20) {
  return request(`/api/journeys?limit=${encodeURIComponent(limit)}`, {
    method: "GET",
  });
}
