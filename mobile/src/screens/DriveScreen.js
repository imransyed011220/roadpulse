import React, { useState } from "react";
import {
  Alert,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import {
  isRecording,
  setActiveLabel,
  startRecording,
  stopRecording,
} from "../services/sensorRecorder";
import { syncNow } from "../services/syncEngine";

const VEHICLE_TYPES = [
  { id: "2-wheeler", label: "2-Wheeler" },
  { id: "4-wheeler", label: "4-Wheeler" },
  { id: "auto", label: "Auto" },
  { id: "bus", label: "Bus" },
];

const ROAD_LABELS = [
  { id: "Normal", color: "#16a34a", desc: "Smooth" },
  { id: "Mild", color: "#ca8a04", desc: "Slight bumps" },
  { id: "Moderate", color: "#ea580c", desc: "Rough patch" },
  { id: "Severe", color: "#dc2626", desc: "Pothole / shock" },
];

function formatElapsed(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds || 0)));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export default function DriveScreen({
  syncStatus,
  onSyncTrigger,
  onJourneyChanged,
}) {
  const [vehicleType, setVehicleType] = useState("2-wheeler");
  const [labelMode, setLabelMode] = useState(false);
  const [selectedLabel, setSelectedLabel] = useState("Normal");
  const [busy, setBusy] = useState(false);
  const [lastResult, setLastResult] = useState(null);

  const [telemetry, setTelemetry] = useState({
    recording: false,
    accelerometer: { x: 0, y: 0, z: 0 },
    gyroscope: { x: 0, y: 0, z: 0 },
    gps: null,
    speedKmh: 0,
    sampleCount: 0,
    bufferedSamples: 0,
    batchesQueued: 0,
    elapsedSeconds: 0,
  });

  const recording = telemetry.recording;

  const handleToggleRecording = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (isRecording() || recording) {
        const result = await stopRecording();
        setTelemetry((prev) => ({ ...prev, recording: false }));
        setLastResult(result);
        onJourneyChanged?.();
      } else {
        setLastResult(null);
        await startRecording({
          vehicleType,
          labelMode,
          initialLabel: selectedLabel,
          onTelemetry: (snap) => setTelemetry(snap),
        });
        onJourneyChanged?.();
      }
    } catch (error) {
      Alert.alert(
        "Recording Error",
        error?.message || "Could not toggle journey recording."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSelectLabel = (labelId) => {
    setSelectedLabel(labelId);
    if (recording && labelMode) {
      setActiveLabel(labelId);
    }
  };

  const handleManualSync = async () => {
    if (onSyncTrigger) {
      await onSyncTrigger();
    } else {
      await syncNow();
    }
    onJourneyChanged?.();
  };

  const pendingBatches = syncStatus?.pendingBatches ?? 0;
  const isOnline = syncStatus?.online !== false;

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.container}
      showsVerticalScrollIndicator={false}
    >
      {/* Sync / Queue Status Strip */}
      <View style={styles.syncCard}>
        <View style={styles.syncLeft}>
          <View
            style={[
              styles.dot,
              syncStatus?.state === "syncing"
                ? styles.dotBlue
                : isOnline
                ? styles.dotGreen
                : styles.dotAmber,
            ]}
          />
          <View style={{ flex: 1 }}>
            <Text style={styles.syncTitle}>
              {syncStatus?.state === "syncing"
                ? "Syncing batches..."
                : isOnline
                ? "Online · Auto-sync ready"
                : "Offline · Saving locally"}
            </Text>
            <Text style={styles.syncSub}>
              {pendingBatches > 0
                ? `${pendingBatches} batch${pendingBatches === 1 ? "" : "es"} queued in SQLite`
                : "All batches synced"}
              {syncStatus?.lastError ? ` · ${syncStatus.lastError}` : ""}
            </Text>
          </View>
        </View>
        <TouchableOpacity
          style={styles.syncBtn}
          onPress={handleManualSync}
          disabled={syncStatus?.isSyncing}
        >
          <Text style={styles.syncBtnText}>
            {syncStatus?.isSyncing ? "..." : "Sync"}
          </Text>
        </TouchableOpacity>
      </View>

      {/* Pre-drive Configuration */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Vehicle Type</Text>
        <View style={styles.chipRow}>
          {VEHICLE_TYPES.map((vt) => {
            const active = vehicleType === vt.id;
            return (
              <TouchableOpacity
                key={vt.id}
                disabled={recording}
                onPress={() => setVehicleType(vt.id)}
                style={[
                  styles.chip,
                  active && styles.chipActive,
                  recording && styles.chipDisabled,
                ]}
              >
                <Text
                  style={[
                    styles.chipText,
                    active && styles.chipTextActive,
                  ]}
                >
                  {vt.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        <View style={styles.switchRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.sectionTitle}>Label Mode (Training Data)</Text>
            <Text style={styles.helpText}>
              Stores raw 25 Hz samples on the server for ML export.
            </Text>
          </View>
          <Switch
            value={labelMode}
            onValueChange={setLabelMode}
            disabled={recording}
            trackColor={{ false: "#334155", true: "#0284c7" }}
            thumbColor="#f8fafc"
          />
        </View>
      </View>

      {/* Live Label Switcher when Label Mode is ON */}
      {labelMode && (
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>
            Active Road Condition Label {recording ? "(Tap to switch live)" : ""}
          </Text>
          <View style={styles.labelGrid}>
            {ROAD_LABELS.map((item) => {
              const active = selectedLabel === item.id;
              return (
                <TouchableOpacity
                  key={item.id}
                  onPress={() => handleSelectLabel(item.id)}
                  style={[
                    styles.labelBtn,
                    active
                      ? { backgroundColor: item.color, borderColor: "#ffffff" }
                      : { borderColor: "#334155", backgroundColor: "#0f172a" },
                  ]}
                >
                  <Text
                    style={[
                      styles.labelBtnTitle,
                      active ? { color: "#ffffff" } : { color: "#e2e8f0" },
                    ]}
                  >
                    {item.id}
                  </Text>
                  <Text
                    style={[
                      styles.labelBtnSub,
                      active ? { color: "#f1f5f9" } : { color: "#94a3b8" },
                    ]}
                  >
                    {item.desc}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>
      )}

      {/* Main Start / Stop Button */}
      <TouchableOpacity
        disabled={busy}
        onPress={handleToggleRecording}
        style={[
          styles.mainBtn,
          recording ? styles.stopBtn : styles.startBtn,
          busy && { opacity: 0.65 },
        ]}
      >
        <Text style={styles.mainBtnText}>
          {busy
            ? "Please wait..."
            : recording
            ? "Stop Journey"
            : "Start Journey (25 Hz)"}
        </Text>
      </TouchableOpacity>

      {/* Last Trip Result */}
      {lastResult && !recording && (
        <View style={styles.resultCard}>
          <Text style={styles.resultTitle}>Journey Saved Locally</Text>
          <Text style={styles.resultSub}>
            Captured {lastResult.totalSamplesCaptured} samples in{" "}
            {lastResult.batchesQueued} batch
            {lastResult.batchesQueued === 1 ? "" : "es"} (
            {formatElapsed(lastResult.elapsedSeconds)}). Auto-sync uploads it to
            MongoDB when reachable.
          </Text>
        </View>
      )}

      {/* Live Trip Metrics */}
      <View style={styles.metricsRow}>
        <MetricTile
          label="Elapsed"
          value={formatElapsed(telemetry.elapsedSeconds)}
        />
        <MetricTile label="Speed" value={`${telemetry.speedKmh.toFixed(1)}`} unit="km/h" />
        <MetricTile label="Samples" value={`${telemetry.sampleCount}`} />
        <MetricTile label="Batches" value={`${telemetry.batchesQueued}`} />
      </View>

      {/* Live Sensor Telemetry */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Accelerometer (g)</Text>
        <View style={styles.axisRow}>
          <AxisVal axis="X" val={telemetry.accelerometer.x} />
          <AxisVal axis="Y" val={telemetry.accelerometer.y} />
          <AxisVal axis="Z" val={telemetry.accelerometer.z} />
        </View>
      </View>

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Gyroscope (rad/s)</Text>
        <View style={styles.axisRow}>
          <AxisVal axis="X" val={telemetry.gyroscope.x} />
          <AxisVal axis="Y" val={telemetry.gyroscope.y} />
          <AxisVal axis="Z" val={telemetry.gyroscope.z} />
        </View>
      </View>

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>GPS Fix</Text>
        <Text style={styles.gpsText}>
          Lat: {telemetry.gps?.latitude?.toFixed(6) ?? "--"} · Lon:{" "}
          {telemetry.gps?.longitude?.toFixed(6) ?? "--"}
        </Text>
        <Text style={styles.gpsSub}>
          Accuracy:{" "}
          {telemetry.gps?.accuracy_m !== null &&
          telemetry.gps?.accuracy_m !== undefined
            ? `${telemetry.gps.accuracy_m.toFixed(1)} m`
            : "--"}{" "}
          · Buffer: {telemetry.bufferedSamples} samples
        </Text>
      </View>
    </ScrollView>
  );
}

function MetricTile({ label, value, unit }) {
  return (
    <View style={styles.metricTile}>
      <Text style={styles.metricLabel}>{label}</Text>
      <Text style={styles.metricValue}>{value}</Text>
      {unit ? <Text style={styles.metricUnit}>{unit}</Text> : null}
    </View>
  );
}

function AxisVal({ axis, val }) {
  return (
    <View style={styles.axisCell}>
      <Text style={styles.axisLabel}>{axis}</Text>
      <Text style={styles.axisValue}>{Number(val || 0).toFixed(3)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: "#020617" },
  container: { padding: 16, paddingBottom: 32 },
  syncCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: "#0f172a",
    borderRadius: 14,
    padding: 12,
    borderWidth: 1,
    borderColor: "#1e293b",
    marginBottom: 12,
  },
  syncLeft: { flexDirection: "row", alignItems: "center", flex: 1, gap: 10 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  dotGreen: { backgroundColor: "#22c55e" },
  dotAmber: { backgroundColor: "#f59e0b" },
  dotBlue: { backgroundColor: "#38bdf8" },
  syncTitle: { color: "#f1f5f9", fontSize: 13, fontWeight: "700" },
  syncSub: { color: "#94a3b8", fontSize: 11, marginTop: 2 },
  syncBtn: {
    backgroundColor: "#1e293b",
    borderWidth: 1,
    borderColor: "#334155",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 10,
    marginLeft: 8,
  },
  syncBtnText: { color: "#38bdf8", fontSize: 12, fontWeight: "700" },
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
    marginBottom: 8,
  },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#334155",
    backgroundColor: "#020617",
  },
  chipActive: { backgroundColor: "#0ea5e9", borderColor: "#38bdf8" },
  chipDisabled: { opacity: 0.55 },
  chipText: { color: "#cbd5e1", fontSize: 12, fontWeight: "600" },
  chipTextActive: { color: "#ffffff" },
  switchRow: {
    flexDirection: "row",
    alignItems: "center",
    borderTopWidth: 1,
    borderTopColor: "#1e293b",
    paddingTop: 10,
    gap: 10,
  },
  helpText: { color: "#64748b", fontSize: 11, marginTop: -4 },
  labelGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  labelBtn: {
    width: "48%",
    borderRadius: 12,
    borderWidth: 1.5,
    paddingVertical: 12,
    paddingHorizontal: 10,
    alignItems: "center",
  },
  labelBtnTitle: { fontSize: 14, fontWeight: "800" },
  labelBtnSub: { fontSize: 11, marginTop: 2 },
  mainBtn: {
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: "center",
    marginBottom: 12,
  },
  startBtn: { backgroundColor: "#0ea5e9" },
  stopBtn: { backgroundColor: "#dc2626" },
  mainBtnText: { color: "#ffffff", fontSize: 16, fontWeight: "800" },
  resultCard: {
    backgroundColor: "#052e16",
    borderWidth: 1,
    borderColor: "#166534",
    borderRadius: 12,
    padding: 12,
    marginBottom: 12,
  },
  resultTitle: { color: "#86efac", fontSize: 13, fontWeight: "700" },
  resultSub: { color: "#bbf7d0", fontSize: 11, marginTop: 3 },
  metricsRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 12,
  },
  metricTile: {
    flex: 1,
    backgroundColor: "#0f172a",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#1e293b",
    paddingVertical: 10,
    alignItems: "center",
  },
  metricLabel: { color: "#94a3b8", fontSize: 10, fontWeight: "600" },
  metricValue: { color: "#f8fafc", fontSize: 16, fontWeight: "800", marginTop: 2 },
  metricUnit: { color: "#64748b", fontSize: 9 },
  axisRow: { flexDirection: "row", gap: 8 },
  axisCell: {
    flex: 1,
    backgroundColor: "#020617",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#1e293b",
    padding: 8,
    alignItems: "center",
  },
  axisLabel: { color: "#64748b", fontSize: 10, fontWeight: "700" },
  axisValue: { color: "#e2e8f0", fontSize: 13, fontWeight: "700", marginTop: 2 },
  gpsText: { color: "#f1f5f9", fontSize: 13, fontWeight: "600" },
  gpsSub: { color: "#94a3b8", fontSize: 11, marginTop: 4 },
});
