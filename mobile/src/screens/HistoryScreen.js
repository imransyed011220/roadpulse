import React, { useCallback, useEffect, useState } from "react";
import {
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { listJourneys } from "../services/api";
import { getLocalJourneys } from "../services/storage";
import { syncNow } from "../services/syncEngine";

function formatDate(iso) {
  if (!iso) return "--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString();
}

function formatDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec || 0)));
  if (s === 0) return "--";
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return mins > 0 ? `${mins}m ${rem}s` : `${rem}s`;
}

function scoreColor(score) {
  const s = Number(score ?? 0);
  if (s >= 80) return "#22c55e";
  if (s >= 60) return "#eab308";
  if (s >= 35) return "#f97316";
  return "#ef4444";
}

export default function HistoryScreen({
  refreshTick,
  syncStatus,
  onSyncComplete,
}) {
  const [localJourneys, setLocalJourneys] = useState([]);
  const [serverJourneys, setServerJourneys] = useState([]);
  const [refreshing, setRefreshing] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [serverError, setServerError] = useState(null);

  const loadData = useCallback(async () => {
    setRefreshing(true);
    setServerError(null);
    try {
      const locals = await getLocalJourneys();
      setLocalJourneys(locals || []);
    } catch {
      setLocalJourneys([]);
    }

    try {
      const res = await listJourneys(20);
      setServerJourneys(res?.journeys || []);
    } catch (err) {
      setServerError(err?.message || "Cannot fetch server journeys");
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData, refreshTick]);

  const handleSyncNow = async () => {
    setSyncing(true);
    try {
      await syncNow();
      await loadData();
      onSyncComplete?.();
    } finally {
      setSyncing(false);
    }
  };

  const pendingBatches = syncStatus?.pendingBatches ?? 0;

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.container}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={loadData}
          tintColor="#38bdf8"
        />
      }
    >
      {/* Sync Queue Header */}
      <View style={styles.queueCard}>
        <View style={{ flex: 1 }}>
          <Text style={styles.queueTitle}>Offline Sync Queue</Text>
          <Text style={styles.queueSub}>
            {pendingBatches} pending batch{pendingBatches === 1 ? "" : "es"} ·{" "}
            {syncStatus?.unsyncedJourneys ?? 0} unsynced trip
            {(syncStatus?.unsyncedJourneys ?? 0) === 1 ? "" : "s"}
          </Text>
        </View>
        <TouchableOpacity
          style={styles.syncButton}
          onPress={handleSyncNow}
          disabled={syncing}
        >
          <Text style={styles.syncButtonText}>
            {syncing ? "Syncing..." : "Sync Now"}
          </Text>
        </TouchableOpacity>
      </View>

      {/* Local Offline Journeys */}
      <Text style={styles.sectionHeader}>
        On This Phone ({localJourneys.length})
      </Text>
      {localJourneys.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyText}>
            No locally recorded trips yet. Start a journey in the Drive tab.
          </Text>
        </View>
      ) : (
        localJourneys.slice(0, 15).map((j) => (
          <View key={j.local_id} style={styles.card}>
            <View style={styles.rowBetween}>
              <Text style={styles.cardTitle}>{formatDate(j.started_at)}</Text>
              <View
                style={[
                  styles.badge,
                  j.synced
                    ? styles.badgeGreen
                    : j.server_journey_id
                    ? styles.badgeBlue
                    : styles.badgeAmber,
                ]}
              >
                <Text style={styles.badgeText}>
                  {j.synced
                    ? "Synced"
                    : j.server_journey_id
                    ? "Uploading"
                    : "Pending Sync"}
                </Text>
              </View>
            </View>
            <Text style={styles.metaText}>
              {j.vehicle_type} · {j.status}
              {j.label_mode ? " · Label Mode" : ""}
            </Text>
          </View>
        ))
      )}

      {/* Server Journeys */}
      <Text style={[styles.sectionHeader, { marginTop: 14 }]}>
        Cloud / Server Trips ({serverJourneys.length})
      </Text>
      {serverError ? (
        <View style={styles.errorCard}>
          <Text style={styles.errorText}>{serverError}</Text>
        </View>
      ) : serverJourneys.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyText}>No synced trips found on backend.</Text>
        </View>
      ) : (
        serverJourneys.map((j) => {
          const hasScore =
            j.avg_health_score !== null && j.avg_health_score !== undefined;
          return (
            <View key={j.id} style={styles.card}>
              <View style={styles.rowBetween}>
                <View style={{ flex: 1, marginRight: 8 }}>
                  <Text style={styles.cardTitle}>
                    {formatDate(j.started_at)}
                  </Text>
                  <Text style={styles.metaText}>
                    {j.vehicle_type} · {j.status}
                    {j.label_mode ? " · Label Mode" : ""}
                  </Text>
                </View>
                <View
                  style={[
                    styles.scorePill,
                    {
                      borderColor: hasScore
                        ? scoreColor(j.avg_health_score)
                        : "#334155",
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.scoreText,
                      {
                        color: hasScore
                          ? scoreColor(j.avg_health_score)
                          : "#94a3b8",
                      },
                    ]}
                  >
                    {hasScore ? `${Number(j.avg_health_score).toFixed(0)}` : "--"}
                  </Text>
                </View>
              </View>
              <View style={styles.statsRow}>
                <Text style={styles.statItem}>
                  Dist:{" "}
                  {j.distance_km !== null && j.distance_km !== undefined
                    ? `${Number(j.distance_km).toFixed(2)} km`
                    : "--"}
                </Text>
                <Text style={styles.statItem}>
                  Dur: {formatDuration(j.duration_sec ?? j.duration_seconds)}
                </Text>
                <Text style={styles.statItem}>
                  Win: {j.window_count ?? 0}
                </Text>
                <Text style={styles.statItem}>
                  Def: {j.defects_detected ?? 0}
                </Text>
              </View>
            </View>
          );
        })
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: "#020617" },
  container: { padding: 16, paddingBottom: 32 },
  queueCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#0f172a",
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: "#1e293b",
    marginBottom: 14,
  },
  queueTitle: { color: "#f8fafc", fontSize: 14, fontWeight: "700" },
  queueSub: { color: "#94a3b8", fontSize: 11, marginTop: 2 },
  syncButton: {
    backgroundColor: "#0ea5e9",
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 10,
  },
  syncButtonText: { color: "#ffffff", fontSize: 12, fontWeight: "700" },
  sectionHeader: {
    color: "#94a3b8",
    fontSize: 11,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0.7,
    marginBottom: 8,
  },
  card: {
    backgroundColor: "#0f172a",
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: "#1e293b",
    marginBottom: 8,
  },
  rowBetween: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  cardTitle: { color: "#f1f5f9", fontSize: 13, fontWeight: "700" },
  metaText: { color: "#94a3b8", fontSize: 11, marginTop: 3 },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 },
  badgeGreen: { backgroundColor: "#14532d" },
  badgeBlue: { backgroundColor: "#0c4a6e" },
  badgeAmber: { backgroundColor: "#78350f" },
  badgeText: { color: "#f8fafc", fontSize: 10, fontWeight: "700" },
  scorePill: {
    minWidth: 42,
    borderWidth: 1.5,
    borderRadius: 10,
    paddingVertical: 4,
    paddingHorizontal: 8,
    alignItems: "center",
  },
  scoreText: { fontSize: 14, fontWeight: "800" },
  statsRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    borderTopWidth: 1,
    borderTopColor: "#1e293b",
    marginTop: 8,
    paddingTop: 7,
  },
  statItem: { color: "#cbd5e1", fontSize: 11 },
  emptyCard: {
    backgroundColor: "#0f172a",
    borderRadius: 12,
    padding: 16,
    borderWidth: 1,
    borderColor: "#1e293b",
    alignItems: "center",
  },
  emptyText: { color: "#64748b", fontSize: 12, textAlign: "center" },
  errorCard: {
    backgroundColor: "#450a0a",
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: "#991b1b",
  },
  errorText: { color: "#fecaca", fontSize: 12 },
});
