import React, { useEffect, useState } from "react";
import {
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { checkHealth, loginUser, registerUser } from "../services/api";
import {
  clearAuthSession,
  DEFAULT_API_URL,
  getAllSettings,
  saveAuthSession,
  setSetting,
} from "../services/storage";
import { syncNow } from "../services/syncEngine";

export default function SettingsScreen({ syncStatus, onSyncTrigger }) {
  const [apiUrl, setApiUrl] = useState(DEFAULT_API_URL);
  const [deviceId, setDeviceId] = useState("--");
  const [healthText, setHealthText] = useState(null);
  const [healthOk, setHealthOk] = useState(false);
  const [testing, setTesting] = useState(false);

  // Auth state
  const [user, setUser] = useState(null);
  const [authMode, setAuthMode] = useState("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState(null);

  useEffect(() => {
    (async () => {
      const s = await getAllSettings();
      setApiUrl(s.api_url || DEFAULT_API_URL);
      setDeviceId(s.device_id || "--");
      if (s.auth_token && s.user_email) {
        setUser({
          name: s.user_name || s.user_email,
          email: s.user_email,
          role: s.user_role || "user",
        });
      }
    })();
  }, []);

  const normalizeUrl = (raw) => String(raw || "").trim().replace(/\/+$/, "");

  const handleSaveUrl = async () => {
    const clean = normalizeUrl(apiUrl) || DEFAULT_API_URL;
    setApiUrl(clean);
    await setSetting("api_url", clean);
    Alert.alert("Saved", `Backend URL updated to:\n${clean}`);
  };

  const handleTestConnection = async () => {
    const clean = normalizeUrl(apiUrl) || DEFAULT_API_URL;
    setApiUrl(clean);
    await setSetting("api_url", clean);
    setTesting(true);
    setHealthText(null);
    try {
      const data = await checkHealth(clean);
      setHealthOk(true);
      setHealthText(
        `OK · db=${data.database} · ML=${data.ml_models_loaded ? "loaded" : "missing"} (${data.scoring_source || "v1"})`
      );
    } catch (err) {
      setHealthOk(false);
      setHealthText(`Failed: ${err?.message || "Unreachable"}`);
    } finally {
      setTesting(false);
    }
  };

  const handleAuthSubmit = async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      const cleanUrl = normalizeUrl(apiUrl) || DEFAULT_API_URL;
      await setSetting("api_url", cleanUrl);

      const res =
        authMode === "register"
          ? await registerUser({
              name: name.trim(),
              email: email.trim(),
              password,
              role: "user",
            })
          : await loginUser({
              email: email.trim(),
              password,
            });
      await saveAuthSession({ token: res.access_token, user: res.user });
      setUser(res.user);
      setPassword("");
    } catch (err) {
      setAuthError(err?.message || "Authentication failed");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    await clearAuthSession();
    setUser(null);
  };

  const handleForceSync = async () => {
    if (onSyncTrigger) {
      await onSyncTrigger();
    } else {
      await syncNow();
    }
  };

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.container}
      keyboardShouldPersistTaps="handled"
    >
      {/* Backend Server Configuration */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Backend API URL</Text>
        <TextInput
          value={apiUrl}
          onChangeText={setApiUrl}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder={DEFAULT_API_URL}
          placeholderTextColor="#64748b"
          style={styles.input}
        />
        <Text style={styles.helpText}>
          Local LAN example: {DEFAULT_API_URL} — or Render HTTPS URL for cloud.
        </Text>
        <View style={styles.btnRow}>
          <TouchableOpacity style={styles.secondaryBtn} onPress={handleSaveUrl}>
            <Text style={styles.secondaryBtnText}>Save URL</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.primaryBtn}
            onPress={handleTestConnection}
            disabled={testing}
          >
            <Text style={styles.primaryBtnText}>
              {testing ? "Testing..." : "Test Connection"}
            </Text>
          </TouchableOpacity>
        </View>
        {healthText ? (
          <View
            style={[
              styles.statusBox,
              healthOk ? styles.statusOk : styles.statusFail,
            ]}
          >
            <Text
              style={[
                styles.statusText,
                { color: healthOk ? "#86efac" : "#fecaca" },
              ]}
            >
              {healthText}
            </Text>
          </View>
        ) : null}
      </View>

      {/* Device & Queue Diagnostics */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Device &amp; Offline Queue</Text>
        <Text style={styles.kvLine}>
          Device ID: <Text style={styles.mono}>{deviceId}</Text>
        </Text>
        <Text style={styles.kvLine}>
          Pending Batches:{" "}
          <Text style={styles.bold}>{syncStatus?.pendingBatches ?? 0}</Text>
        </Text>
        <Text style={styles.kvLine}>
          Pending Samples:{" "}
          <Text style={styles.bold}>{syncStatus?.pendingSamples ?? 0}</Text>
        </Text>
        <Text style={styles.kvLine}>
          Unsynced Journeys:{" "}
          <Text style={styles.bold}>{syncStatus?.unsyncedJourneys ?? 0}</Text>
        </Text>
        <TouchableOpacity
          style={[styles.secondaryBtn, { marginTop: 10 }]}
          onPress={handleForceSync}
          disabled={syncStatus?.isSyncing}
        >
          <Text style={styles.secondaryBtnText}>
            {syncStatus?.isSyncing ? "Syncing..." : "Force Sync Now"}
          </Text>
        </TouchableOpacity>
      </View>

      {/* Optional Account Login */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Account (Optional)</Text>
        {user ? (
          <View>
            <Text style={styles.kvLine}>
              Signed in as <Text style={styles.bold}>{user.name}</Text>
            </Text>
            <Text style={styles.helpText}>
              {user.email} · role: {user.role}
            </Text>
            <TouchableOpacity
              style={[styles.dangerBtn, { marginTop: 10 }]}
              onPress={handleLogout}
            >
              <Text style={styles.dangerBtnText}>Sign Out</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View>
            <View style={styles.toggleRow}>
              <TouchableOpacity
                style={[
                  styles.toggleTab,
                  authMode === "login" && styles.toggleActive,
                ]}
                onPress={() => {
                  setAuthMode("login");
                  setAuthError(null);
                }}
              >
                <Text style={styles.toggleText}>Sign In</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.toggleTab,
                  authMode === "register" && styles.toggleActive,
                ]}
                onPress={() => {
                  setAuthMode("register");
                  setAuthError(null);
                }}
              >
                <Text style={styles.toggleText}>Register</Text>
              </TouchableOpacity>
            </View>
            {authMode === "register" && (
              <TextInput
                value={name}
                onChangeText={setName}
                placeholder="Full Name"
                placeholderTextColor="#64748b"
                style={styles.input}
              />
            )}
            <TextInput
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              keyboardType="email-address"
              placeholder="Email"
              placeholderTextColor="#64748b"
              style={styles.input}
            />
            <TextInput
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              placeholder="Password"
              placeholderTextColor="#64748b"
              style={styles.input}
            />
            {authError ? (
              <Text style={styles.authError}>{authError}</Text>
            ) : null}
            <TouchableOpacity
              style={styles.primaryBtn}
              onPress={handleAuthSubmit}
              disabled={authBusy}
            >
              <Text style={styles.primaryBtnText}>
                {authBusy
                  ? "Submitting..."
                  : authMode === "login"
                  ? "Sign In"
                  : "Create Account"}
              </Text>
            </TouchableOpacity>
          </View>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: "#020617" },
  container: { padding: 16, paddingBottom: 32 },
  card: {
    backgroundColor: "#0f172a",
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: "#1e293b",
    marginBottom: 12,
  },
  sectionTitle: {
    color: "#cbd5e1",
    fontSize: 12,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0.6,
    marginBottom: 10,
  },
  input: {
    backgroundColor: "#020617",
    borderWidth: 1,
    borderColor: "#334155",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: "#f8fafc",
    fontSize: 13,
    marginBottom: 8,
  },
  helpText: { color: "#64748b", fontSize: 11, marginBottom: 10 },
  btnRow: { flexDirection: "row", gap: 8 },
  primaryBtn: {
    flex: 1,
    backgroundColor: "#0ea5e9",
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: "center",
  },
  primaryBtnText: { color: "#ffffff", fontWeight: "700", fontSize: 13 },
  secondaryBtn: {
    flex: 1,
    backgroundColor: "#1e293b",
    borderWidth: 1,
    borderColor: "#334155",
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: "center",
  },
  secondaryBtnText: { color: "#38bdf8", fontWeight: "700", fontSize: 13 },
  dangerBtn: {
    backgroundColor: "#450a0a",
    borderWidth: 1,
    borderColor: "#991b1b",
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: "center",
  },
  dangerBtnText: { color: "#fecaca", fontWeight: "700", fontSize: 13 },
  statusBox: {
    marginTop: 10,
    borderRadius: 10,
    borderWidth: 1,
    padding: 10,
  },
  statusOk: { backgroundColor: "#052e16", borderColor: "#166534" },
  statusFail: { backgroundColor: "#450a0a", borderColor: "#991b1b" },
  statusText: { fontSize: 12, fontWeight: "600" },
  kvLine: { color: "#cbd5e1", fontSize: 12, marginBottom: 5 },
  mono: { fontFamily: "monospace", color: "#38bdf8", fontSize: 11 },
  bold: { color: "#f8fafc", fontWeight: "700" },
  toggleRow: { flexDirection: "row", gap: 8, marginBottom: 10 },
  toggleTab: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#334155",
    backgroundColor: "#020617",
    alignItems: "center",
  },
  toggleActive: { backgroundColor: "#1e293b", borderColor: "#38bdf8" },
  toggleText: { color: "#e2e8f0", fontSize: 12, fontWeight: "700" },
  authError: { color: "#fca5a5", fontSize: 12, marginBottom: 8 },
});
