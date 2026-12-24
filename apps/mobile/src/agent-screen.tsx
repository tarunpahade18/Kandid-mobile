import type { Job } from "@swipe-jobs/shared";
import React, { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { apiJson } from "./auth-client";
import { c, f, theme } from "./theme";

/**
 * Agent page (restored — Tarun: "agent page was good, it showed the agent
 * activity, keep it"). Shows the shared VM worker status, your applications
 * in the shared queue with tailoring + logs, and anonymised platform
 * activity. Polls every 4s while open.
 */

interface ApplicationRow {
  application: {
    id: string;
    status: string;
    tailoredCoverNote: string;
    matchedKeywords: string[];
    matchScore: number;
    logLines: string[];
    createdAt: string;
  };
  job: Job;
  queuePosition: number | null;
}

interface VmStatus {
  workersOnline: number;
  queueLength: number;
  submittedTotal: number;
  worker: { workerId: string; status: string } | null;
}

interface ActivityRow {
  status: string;
  company: string;
  role: string;
  createdAt: string;
  who: string;
}

const demoRows: ApplicationRow[] = [
  {
    application: {
      id: "demo-1",
      status: "applying",
      tailoredCoverNote:
        "Hi Razorpay team — I'm Tarun, React Native developer building Bytestock AI. Relevant work: Insect Catch — Pokémon Go for insects.",
      matchedKeywords: ["React Native", "TypeScript"],
      matchScore: 92,
      logLines: [
        "Queued — waiting for the shared VM worker.",
        "Tailored for Razorpay — 92% keyword match (React Native, TypeScript).",
        "[browser-use:simulate] Would open the Razorpay career page and fill the form.",
      ],
      createdAt: new Date().toISOString(),
    },
    job: {
      id: "demo-job-1",
      company: "Razorpay",
      role: "React Native Engineer",
      location: "Bengaluru",
      remote: true,
      salaryMinLpa: 24,
      salaryMaxLpa: 36,
      skills: ["React Native", "TypeScript"],
      pitch: "",
      perks: [],
      applyUrl: "",
      source: "greenhouse",
    },
    queuePosition: 1,
  },
];

const demoActivity: ActivityRow[] = [
  { status: "submitted", company: "CRED", role: "Frontend Engineer", createdAt: new Date().toISOString(), who: "A***" },
  { status: "tailoring", company: "Zerodha", role: "Mobile Engineer", createdAt: new Date().toISOString(), who: "R***" },
  { status: "queued", company: "Swiggy", role: "SDE-1", createdAt: new Date().toISOString(), who: "P***" },
];

export function AgentScreen({ demoMode }: { demoMode: boolean }) {
  const [rows, setRows] = useState<ApplicationRow[]>(demoMode ? demoRows : []);
  const [vm, setVm] = useState<VmStatus | null>(
    demoMode ? { workersOnline: 1, queueLength: 4, submittedTotal: 128, worker: { workerId: "vm-worker-01", status: "processing" } } : null,
  );
  const [activity, setActivity] = useState<ActivityRow[]>(demoMode ? demoActivity : []);
  const [error, setError] = useState("");
  const [otpCodes, setOtpCodes] = useState<Record<string, string>>({});
  const [otpNotice, setOtpNotice] = useState("");

  async function submitOtp(applicationId: string) {
    const code = (otpCodes[applicationId] ?? "").trim();
    if (!/^\d{4,8}$/.test(code)) { setOtpNotice("Enter the 4–8 digit code from your email."); return; }
    try {
      await apiJson(`/applications/${applicationId}/otp`, { method: "POST", body: JSON.stringify({ code }) });
      setOtpCodes((m) => ({ ...m, [applicationId]: "" }));
      setOtpNotice("OTP sent to the agent ✓ continuing your application…");
      load();
    } catch (e) {
      setOtpNotice(e instanceof Error ? e.message : "Couldn't send OTP");
    }
  }

  const load = useCallback(async () => {
    if (demoMode) return;
    try {
      const data = await apiJson<{ applications: ApplicationRow[]; vm: VmStatus }>("/applications");
      setRows(data.applications);
      setVm(data.vm);
      setError("");
      const feed = await apiJson<{ activity: ActivityRow[] }>("/queue/activity").catch(() => null);
      if (feed) setActivity(feed.activity.slice(-12).reverse());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load agent activity");
    }
  }, [demoMode]);

  useEffect(() => {
    load();
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [load]);

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.screen}>
      <Text style={styles.eyebrow}>02 / Agent</Text>
      <Text style={styles.h2}>Quietly relentless<Text style={{ color: c.accent }}>.</Text></Text>
      <Text style={styles.sub}>
        One shared VM worker applies for everyone — right-swipes join the queue, get tailored to each job, and submitted
        on the company's career page.
      </Text>

      <View style={styles.vmCard}>
        <View style={styles.vmStatusRow}>
          <View style={[styles.liveDot, !vm?.workersOnline && styles.liveDotQuiet]} />
          <Text style={styles.vmText}>{vm?.workersOnline ? "Worker online" : "Worker offline"}</Text>
        </View>
        <Text style={styles.vmSub}>
          {vm ? `${vm.queueLength} in shared queue · ${vm.submittedTotal} submitted all-time` : "Loading…"}
          {demoMode ? " · demo data" : ""}
        </Text>
      </View>

      {!!error && <Text style={styles.error}>{error}</Text>}
      {!demoMode && (
        <Pressable style={styles.refreshButton} onPress={load}>
          <Text style={styles.refreshText}>Refresh activity</Text>
        </Pressable>
      )}

      <Text style={styles.sectionTitle}>Your applications</Text>
      {rows.length === 0 && <Text style={styles.sub}>No applications yet — swipe right on Discover and the agent picks it up.</Text>}
      {rows.map(({ application, job, queuePosition }) => (
        <View key={application.id} style={styles.listCard}>
          <Text style={styles.company}>
            {job.company} — {job.role}
          </Text>
          <Text style={styles.meta}>
            Status: {application.status}
            {queuePosition ? ` · #${queuePosition} in shared queue` : ""}
            {application.matchScore ? ` · ${application.matchScore}% tailored match` : ""}
          </Text>
          {!!application.matchedKeywords.length && (
            <Text style={styles.sub}>Matched: {application.matchedKeywords.join(", ")}</Text>
          )}
          {!!application.tailoredCoverNote && <Text style={styles.coverNote}>“{application.tailoredCoverNote}”</Text>}
          {application.status === "awaiting_otp" && (
            <View style={styles.otpBox}>
              <Text style={styles.otpTitle}>Email code needed · {job.company}</Text>
              <Text style={styles.sub}>Application paused — enter the code and the agent continues. (Connect Gmail in Profile to skip this next time, optional.)</Text>
              <TextInput
                style={styles.otpInput}
                placeholder="123456"
                placeholderTextColor={c.mutedForeground}
                keyboardType="number-pad"
                maxLength={8}
                value={otpCodes[application.id] ?? ""}
                onChangeText={(v) => setOtpCodes((m) => ({ ...m, [application.id]: v.replace(/[^0-9]/g, "") }))}
              />
              <Pressable style={styles.otpButton} onPress={() => submitOtp(application.id)}>
                <Text style={styles.otpButtonText}>Send OTP to agent</Text>
              </Pressable>
              {!!otpNotice && <Text style={styles.sub}>{otpNotice}</Text>}
            </View>
          )}
          {application.logLines.slice(-5).map((line, i) => (
            <Text key={i} style={styles.logLine}>
              {line}
            </Text>
          ))}
        </View>
      ))}

      <Text style={styles.sectionTitle}>Agent activity</Text>
      {activity.length === 0 && <Text style={styles.sub}>No activity yet.</Text>}
      {activity.map((row, i) => (
        <View key={i} style={styles.activityRow}>
          <Text style={styles.activityText}>
            {row.who} · {row.company} / {row.role}
          </Text>
          <Text style={styles.activityStatus}>{row.status}</Text>
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: 20, gap: 14 },
  eyebrow: { fontFamily: f.sansMedium, fontSize: 11, letterSpacing: 1.8, textTransform: "uppercase", color: c.mutedForeground },
  h2: { fontFamily: f.displaySemiBold, fontSize: 28, letterSpacing: -0.9, color: c.foreground },
  sectionTitle: { fontFamily: f.sansMedium, fontSize: 11, letterSpacing: 1.8, textTransform: "uppercase", color: c.mutedForeground, marginTop: 10 },
  sub: { fontFamily: f.sans, fontSize: 14, color: c.mutedForeground, lineHeight: 20 },
  error: { color: c.destructive, fontFamily: f.sans, fontSize: 14 },
  vmCard: { backgroundColor: c.ink, borderRadius: theme.radius.panel, borderCurve: "continuous", padding: 20, gap: 8, borderWidth: 1, borderColor: c.inkLine },
  vmStatusRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  liveDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: c.accent },
  liveDotQuiet: { backgroundColor: c.inkMuted },
  vmText: { color: c.inkForeground, fontFamily: f.sansSemiBold, fontSize: 15 },
  vmSub: { color: c.inkMuted, fontFamily: f.sans, fontSize: 13 },
  refreshButton: { alignSelf: "flex-start", minHeight: 44, backgroundColor: c.ink, paddingHorizontal: 16, paddingVertical: 12, borderRadius: theme.radius.pill, justifyContent: "center" },
  refreshText: { fontFamily: f.sansMedium, fontSize: 13, color: c.background },
  listCard: { backgroundColor: c.card, borderRadius: theme.radius.card, borderCurve: "continuous", padding: 18, gap: 6, borderWidth: 1, borderColor: c.border },
  company: { fontFamily: f.displaySemiBold, fontSize: 17, letterSpacing: -0.4, color: c.foreground },
  meta: { fontFamily: f.sansMedium, fontSize: 13, color: c.ink75 },
  coverNote: { fontFamily: f.sans, color: c.mutedForeground, fontSize: 14, lineHeight: 20 },
  logLine: { fontFamily: f.sans, fontSize: 12, lineHeight: 18, color: c.mutedForeground, borderTopWidth: 1, borderTopColor: c.border, paddingTop: 6 },
  activityRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", backgroundColor: c.card, borderRadius: theme.radius.input, borderCurve: "continuous", paddingHorizontal: 14, paddingVertical: 11, minHeight: 46, borderWidth: 1, borderColor: c.border },
  activityText: { fontFamily: f.sans, fontSize: 14, color: c.foreground, flex: 1 },
  otpBox: { backgroundColor: c.muted, borderRadius: theme.radius.input, padding: 14, gap: 8, borderWidth: 1, borderColor: c.accent },
  otpTitle: { fontFamily: f.sansSemiBold, fontSize: 15, color: c.foreground },
  otpInput: { backgroundColor: c.card, borderRadius: theme.radius.input, borderWidth: 1, borderColor: c.border, paddingHorizontal: 14, paddingVertical: 12, fontSize: 20, letterSpacing: 4, color: c.foreground, fontFamily: f.sansSemiBold },
  otpButton: { minHeight: 48, backgroundColor: c.ink, borderRadius: theme.radius.pill, paddingVertical: 12, alignItems: "center", justifyContent: "center" },
  otpButtonText: { fontFamily: f.sansMedium, fontSize: 14, color: c.background },
  activityStatus: { fontFamily: f.sansSemiBold, fontSize: 11, letterSpacing: 1.2, color: c.accent, textTransform: "uppercase" },
});
