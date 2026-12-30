import React, { useCallback, useEffect, useState } from "react";
import { StatusBar, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import DriveScreen from "./src/screens/DriveScreen";
import HistoryScreen from "./src/screens/HistoryScreen";
import SettingsScreen from "./src/screens/SettingsScreen";
import { initStorage } from "./src/services/storage";
import { startAutoSync, stopAutoSync, syncNow } from "./src/services/syncEngine";

const TABS = [
  { id: "drive", label: "Drive" },
  { id: "history", label: "History" },
  { id: "settings", label: "Settings" },
];

export default function App() {
  const [activeTab, setActiveTab] = useState("drive");
  const [ready, setReady] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [syncStatus, setSyncStatus] = useState({
    online: true,
    isSyncing: false,
    state: "idle",
    pendingBatches: 0,
    pendingSamples: 0,
    unsyncedJourneys: 0,
    lastError: null,
  });

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        await initStorage();
      } finally {
        if (mounted) {
          setReady(true);
          startAutoSync((status) => {
            if (mounted) setSyncStatus((prev) => ({ ...prev, ...status }));
          });
        }
      }
    })();

    return () => {
      mounted = false;
      stopAutoSync();
    };
  }, []);

  const handleSyncTrigger = useCallback(async () => {
    await syncNow();
    setRefreshTick((t) => t + 1);
  }, []);

  const handleJourneyChanged = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  const pendingBatches = syncStatus?.pendingBatches ?? 0;

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.safe} edges={["top", "left", "right", "bottom"]}>
        <StatusBar barStyle="light-content" backgroundColor="#020617" />

        {/* Header */}
        <View style={styles.header}>
          <View>
            <Text style={styles.title}>RoadPulse</Text>
            <Text style={styles.subtitle}>Phase 2 · Offline-First 25 Hz Collector</Text>
          </View>
          <View
            style={[
              styles.pill,
              syncStatus.online ? styles.pillOnline : styles.pillOffline,
            ]}
          >
            <View
              style={[
                styles.pillDot,
                {
                  backgroundColor: syncStatus.isSyncing
                    ? "#38bdf8"
                    : syncStatus.online
                    ? "#22c55e"
                    : "#f59e0b",
                },
              ]}
            />
            <Text style={styles.pillText}>
              {syncStatus.isSyncing
                ? "Syncing"
                : syncStatus.online
                ? "Online"
                : "Offline"}
            </Text>
          </View>
        </View>

        {/* Active Screen */}
        <View style={styles.body}>
          {!ready ? (
            <View style={styles.loading}>
              <Text style={styles.loadingText}>Initializing offline SQLite...</Text>
            </View>
          ) : activeTab === "drive" ? (
            <DriveScreen
              syncStatus={syncStatus}
              onSyncTrigger={handleSyncTrigger}
              onJourneyChanged={handleJourneyChanged}
            />
          ) : activeTab === "history" ? (
            <HistoryScreen
              refreshTick={refreshTick}
              syncStatus={syncStatus}
              onSyncComplete={handleJourneyChanged}
            />
          ) : (
            <SettingsScreen
              syncStatus={syncStatus}
              onSyncTrigger={handleSyncTrigger}
            />
          )}
        </View>

        {/* Bottom 3-Tab Navigation */}
        <View style={styles.tabBar}>
          {TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <TouchableOpacity
                key={tab.id}
                onPress={() => setActiveTab(tab.id)}
                style={[styles.tabItem, active && styles.tabItemActive]}
              >
                <View style={styles.tabLabelRow}>
                  <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>
                    {tab.label}
                  </Text>
                  {tab.id === "history" && pendingBatches > 0 && (
                    <View style={styles.badge}>
                      <Text style={styles.badgeText}>{pendingBatches}</Text>
                    </View>
                  )}
                </View>
              </TouchableOpacity>
            );
          })}
        </View>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#020617" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#1e293b",
    backgroundColor: "#020617",
  },
  title: { color: "#f8fafc", fontSize: 20, fontWeight: "800" },
  subtitle: { color: "#64748b", fontSize: 11, marginTop: 1 },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  pillOnline: { backgroundColor: "#052e16", borderColor: "#166534" },
  pillOffline: { backgroundColor: "#451a03", borderColor: "#92400e" },
  pillDot: { width: 7, height: 7, borderRadius: 4 },
  pillText: { color: "#f1f5f9", fontSize: 11, fontWeight: "700" },
  body: { flex: 1 },
  loading: { flex: 1, alignItems: "center", justifyContent: "center" },
  loadingText: { color: "#94a3b8", fontSize: 13 },
  tabBar: {
    flexDirection: "row",
    borderTopWidth: 1,
    borderTopColor: "#1e293b",
    backgroundColor: "#0f172a",
    paddingHorizontal: 8,
    paddingVertical: 8,
    gap: 8,
  },
  tabItem: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 11,
    alignItems: "center",
  },
  tabItemActive: { backgroundColor: "#0ea5e9" },
  tabLabelRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  tabLabel: { color: "#94a3b8", fontSize: 13, fontWeight: "700" },
  tabLabelActive: { color: "#ffffff" },
  badge: {
    backgroundColor: "#ef4444",
    borderRadius: 999,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 5,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: { color: "#ffffff", fontSize: 10, fontWeight: "800" },
});
