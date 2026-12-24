import type { Job } from "@swipe-jobs/shared";
import { StatusBar } from "expo-status-bar";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Animated,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  Platform,
} from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import * as AppleAuthentication from "expo-apple-authentication";
import * as Crypto from "expo-crypto";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { apiJson, authClient } from "./src/auth-client";
import { AgentScreen } from "./src/agent-screen";
import { ProfileScreen } from "./src/profile-screen";
import { ResumeOnboarding } from "./src/resume-onboarding";
import { sampleJobs } from "./src/sample-jobs";
import { c, f, theme } from "./src/theme";
import { useFonts } from "expo-font";
import { InterTight_500Medium } from "@expo-google-fonts/inter-tight/500Medium";
import { InterTight_600SemiBold } from "@expo-google-fonts/inter-tight/600SemiBold";
import { InterTight_700Bold } from "@expo-google-fonts/inter-tight/700Bold";
import { Geist_400Regular } from "@expo-google-fonts/geist/400Regular";
import { Geist_500Medium } from "@expo-google-fonts/geist/500Medium";
import { Geist_600SemiBold } from "@expo-google-fonts/geist/600SemiBold";

type Tab = "discover" | "agent" | "resume" | "profile";
type Direction = "left" | "right" | "super";

export default function App() {
  const { data: session, isPending } = authClient.useSession();
  const [fontsLoaded] = useFonts({
    "Geist-Regular": Geist_400Regular,
    "Geist-Medium": Geist_500Medium,
    "Geist-SemiBold": Geist_600SemiBold,
    InterTight_500Medium,
    InterTight_600SemiBold,
    InterTight_700Bold,
  });
  const [tab, setTab] = useState<Tab>("discover");
  const [demoMode, setDemoMode] = useState(false);
  const [needsOnboarding, setNeedsOnboarding] = useState<boolean | null>(null);

  useEffect(() => {
    if (!session?.user?.id) { setNeedsOnboarding(null); return; }
    let cancelled = false;
    setNeedsOnboarding(null);
    apiJson<{ profile: { resumeText?: string } | null }>("/profile")
      .then(({ profile }) => { if (!cancelled) setNeedsOnboarding(!profile?.resumeText?.trim()); })
      .catch(() => { if (!cancelled) setNeedsOnboarding(false); });
    return () => { cancelled = true; };
  }, [session?.user?.id]);

  if (isPending || !fontsLoaded || (session && needsOnboarding === null)) {
    return (
      <SafeAreaProvider>
        <View style={styles.center}>
          <Image source={require("./assets/icon.png")} style={{ width: 96, height: 96, borderRadius: 24 }} resizeMode="contain" />
          <ActivityIndicator size="large" color={c.accent} />
        </View>
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.root}>
        <StatusBar style="light" />
        <View style={styles.shell}>
          <View style={styles.header}>
            <Text style={styles.logo}>Kandid<Text style={{ color: c.accent }}>.</Text></Text>
            {demoMode && <Text style={styles.demoBadge}>DEMO — add env to go live</Text>}
          </View>

        {!session && !demoMode ? (
          <AuthScreen onDemo={() => setDemoMode(true)} />
        ) : needsOnboarding && !demoMode ? (
          <ResumeOnboarding onComplete={() => { setNeedsOnboarding(false); setTab("resume"); }} />
        ) : (
          <>
            <View style={{ flex: 1 }}>
              {tab === "discover" && <Discover demoMode={demoMode} />}
              {tab === "agent" && <AgentScreen demoMode={demoMode} />}
              {tab === "resume" && <ProfileScreen demoMode={demoMode} name={session?.user?.name ?? "Demo user"} onSignOut={async () => { setDemoMode(false); await authClient.signOut().catch(() => {}); }} onProfileDeleted={() => setNeedsOnboarding(true)} showAccountActions={false} />}
              {tab === "profile" && (
                <ProfileScreen
                  demoMode={demoMode}
                  name={session?.user?.name ?? "Demo user"}
                  onProfileDeleted={() => setNeedsOnboarding(true)}
                  onSignOut={async () => {
                    setDemoMode(false);
                    await authClient.signOut().catch(() => {});
                  }}
                />
              )}
            </View>
            <View style={styles.tabBar} accessibilityRole="tablist">
              {(
                [
                  ["discover", "Discover", "search-outline", "search"],
                  ["agent", "Agent", "sparkles-outline", "sparkles"],
                  ["resume", "Resume", "document-text-outline", "document-text"],
                  ["profile", "Profile", "person-outline", "person"],
                ] as [Tab, string, keyof typeof Ionicons.glyphMap, keyof typeof Ionicons.glyphMap][]
              ).map(([key, label, icon, activeIcon]) => (
                <Pressable
                  key={key}
                  accessibilityRole="tab"
                  accessibilityLabel={`${label} tab`}
                  accessibilityState={{ selected: tab === key }}
                  onPress={() => setTab(key)}
                  style={styles.tabButton}
                >
                  <Ionicons name={tab === key ? activeIcon : icon} size={21} color={tab === key ? c.accent : c.inkMuted} />
                  <Text style={[styles.tabLabel, tab === key && styles.tabLabelActive]}>{label}</Text>
                </Pressable>
              ))}
            </View>
          </>
        )}
        </View>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

/* ------------------------------ Auth ------------------------------ */

function AuthScreen({ onDemo }: { onDemo: () => void }) {
  const [mode, setMode] = useState<"signIn" | "signUp">("signUp");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [appleAvailable, setAppleAvailable] = useState(false);

  useEffect(() => {
    if (Platform.OS !== "ios") return;
    void AppleAuthentication.isAvailableAsync().then(setAppleAvailable).catch(() => setAppleAvailable(false));
  }, []);

  async function submit() {
    setBusy(true);
    setError("");
    try {
      const result =
        mode === "signUp"
          ? await authClient.signUp.email({ name: name || "Job Seeker", email, password })
          : await authClient.signIn.email({ email, password });
      if (result.error) setError(result.error.message ?? "Auth failed. Is the API running with env set?");
    } catch {
      setError("Can't reach the API. Check EXPO_PUBLIC_API_URL and that apps/api is running.");
    } finally {
      setBusy(false);
    }
  }

  async function signInWithApple() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const nonce = Crypto.randomUUID();
      const hashedNonce = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, nonce);
      const credential = await AppleAuthentication.signInAsync({
        nonce: hashedNonce,
        requestedScopes: [
          AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
          AppleAuthentication.AppleAuthenticationScope.EMAIL,
        ],
      });
      if (!credential.identityToken) throw new Error("Apple did not return an identity token. Please try again.");
      const result = await authClient.signIn.social({
        provider: "apple",
        idToken: {
          token: credential.identityToken,
          nonce,
          user: {
            email: credential.email ?? undefined,
            name: {
              firstName: credential.fullName?.givenName ?? undefined,
              lastName: credential.fullName?.familyName ?? undefined,
            },
          },
        },
      });
      if (result.error) setError(result.error.message ?? "Apple sign in failed.");
    } catch (cause) {
      const code = (cause as { code?: string })?.code;
      if (code !== "ERR_REQUEST_CANCELED") {
        setError(cause instanceof Error ? cause.message : "Apple sign in failed. Please try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.authScreen}>
      <View style={styles.authIntro}>
        <Text style={styles.eyebrow}>Your job agent</Text>
        <Text style={styles.h1}>You swipe.{`\n`}Kandid applies<Text style={{ color: c.accent }}>.</Text></Text>
      </View>
      <Text style={styles.sub}>
        Review the role. Approve the application. Kandid handles the repetitive work.
      </Text>
      <Text style={styles.trustLine}>No invented experience  ·  You approve every send</Text>
      {mode === "signUp" && (
        <TextInput style={styles.input} placeholder="Your name" placeholderTextColor={c.mutedForeground} value={name} onChangeText={setName} />
      )}
      <TextInput style={styles.input} placeholder="Email" placeholderTextColor={c.mutedForeground} autoCapitalize="none" keyboardType="email-address" value={email} onChangeText={setEmail} />
      <TextInput style={styles.input} placeholder="Password" placeholderTextColor={c.mutedForeground} secureTextEntry value={password} onChangeText={setPassword} />
      {!!error && <Text style={styles.error}>{error}</Text>}
      <Pressable style={styles.primaryButton} onPress={submit} disabled={busy}>
        <Text style={styles.primaryButtonText}>{busy ? "…" : mode === "signUp" ? "Create account" : "Sign in"}</Text>
      </Pressable>
      {appleAvailable && (
        <AppleAuthentication.AppleAuthenticationButton
          buttonType={AppleAuthentication.AppleAuthenticationButtonType.SIGN_IN}
          buttonStyle={AppleAuthentication.AppleAuthenticationButtonStyle.BLACK}
          cornerRadius={theme.radius.pill}
          style={{ width: "100%", height: 52, opacity: busy ? 0.6 : 1 }}
          onPress={signInWithApple}
        />
      )}
      <Pressable onPress={() => setMode(mode === "signUp" ? "signIn" : "signUp")}>
        <Text style={styles.link}>{mode === "signUp" ? "Already have an account? Sign in" : "New here? Create account"}</Text>
      </Pressable>
      <Pressable onPress={onDemo}>
        <Text style={styles.link}>Just look around (demo deck, no backend needed)</Text>
      </Pressable>
    </ScrollView>
  );
}

/* ---------------------------- Discover ---------------------------- */

function Discover({ demoMode }: { demoMode: boolean }) {
  const [deck, setDeck] = useState<Job[]>(demoMode ? sampleJobs : []);
  const [loading, setLoading] = useState(!demoMode);
  const [notice, setNotice] = useState("");
  const pan = useRef(new Animated.ValueXY()).current;

  const load = useCallback(async () => {
    if (demoMode) return;
    setLoading(true);
    try {
      const data = await apiJson<{ jobs: Job[] }>("/jobs/deck");
      setDeck(data.jobs);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Failed to load jobs");
      setDeck(sampleJobs);
    } finally {
      setLoading(false);
    }
  }, [demoMode]);

  useEffect(() => {
    load();
  }, [load]);

  const top = deck[0];

  const swipe = useCallback(
    async (direction: Direction) => {
      if (!top) return;
      Animated.timing(pan, {
        toValue: { x: direction === "left" ? -500 : direction === "right" ? 500 : 0, y: direction === "super" ? -600 : 40 },
        duration: 220,
        useNativeDriver: true,
      }).start(async () => {
        pan.setValue({ x: 0, y: 0 });
        setDeck((d) => d.slice(1));
        if (direction !== "left") {
          setNotice(
            demoMode
              ? `Queued (demo): VM will tailor + apply to ${top.company}.`
              : `Queued: shared VM will tailor + apply to ${top.company}.`,
          );
        }
        if (!demoMode) {
          try {
            const result = await apiJson<{ queuePosition: number | null }>("/swipes", {
              method: "POST",
              body: JSON.stringify({ jobId: top.id, direction }),
            });
            if (result.queuePosition) setNotice(`You're #${result.queuePosition} in the shared VM queue for ${top.company}.`);
          } catch (e) {
            setNotice(e instanceof Error ? e.message : "Swipe failed");
          }
        }
      });
    },
    [top, demoMode, pan],
  );

  const responder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) > 8 || Math.abs(g.dy) > 8,
        onPanResponderMove: Animated.event([null, { dx: pan.x, dy: pan.y }], { useNativeDriver: false }),
        onPanResponderRelease: (_e, g) => {
          if (g.dx > 110) swipe("right");
          else if (g.dx < -110) swipe("left");
          else if (g.dy < -130) swipe("super");
          else Animated.spring(pan, { toValue: { x: 0, y: 0 }, useNativeDriver: true }).start();
        },
      }),
    [pan, swipe],
  );

  const rotate = pan.x.interpolate({ inputRange: [-200, 200], outputRange: ["-10deg", "10deg"] });

  if (loading) return <View style={styles.center}><ActivityIndicator size="large" color={c.accent} /></View>;

  return (
    <View style={styles.screen}>
      <Text style={styles.eyebrow}>01 / Discover</Text>
      <Text style={styles.h2}>Roles worth a look<Text style={{ color: c.accent }}>.</Text></Text>
      {!!notice && <Text style={styles.notice}>{notice}</Text>}
      {!top ? (
        <View style={styles.center}>
          <Text style={styles.h2}>Deck empty<Text style={{ color: c.accent }}>.</Text></Text>
          <Text style={styles.sub}>No roles left in this deck. Check Agent for queue activity and Resume for your saved details.</Text>
          <Pressable style={styles.primaryButton} onPress={load}>
            <Text style={styles.primaryButtonText}>Reload deck</Text>
          </Pressable>
        </View>
      ) : (
        <>
          <Animated.View
            {...responder.panHandlers}
            style={[styles.cardFrame, { transform: [{ translateX: pan.x }, { translateY: pan.y }, { rotate }] }]}
          >
            <View style={styles.card}>
              <View style={styles.cardTop}>
                <View style={styles.avatar}>
                  <Text style={styles.avatarText}>{top.company.slice(0, 1)}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.company}>{top.company}</Text>
                  <Text style={styles.role}>{top.role}</Text>
                </View>
                <Text style={styles.matchBadge}>{top.matchScore ?? 70}% match</Text>
              </View>
              <Text style={styles.meta}>
                {top.location} · {top.remote ? "Remote" : "On-site"}
                {top.salaryMinLpa ? `   INR ${top.salaryMinLpa}–${top.salaryMaxLpa} LPA` : ""}
              </Text>
              <Text style={styles.pitch}>{top.pitch}</Text>
              <View style={styles.chips}>
                {top.skills.map((s) => (
                  <Text key={s} style={styles.chip}>{s}</Text>
                ))}
              </View>
              <View style={styles.chips}>
                {top.perks.map((p) => (
                  <Text key={p} style={styles.perk}>· {p}</Text>
                ))}
              </View>
              <Text style={styles.source}>Applies via {top.source} (direct career page — no big job boards)</Text>
            </View>
          </Animated.View>

          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Pass on this role"
              style={[styles.actionButton, styles.passButton]}
              onPress={() => swipe("left")}
            >
              <Text style={styles.actionText}>Pass</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Add this role to priority queue"
              style={[styles.actionButton, styles.superButton]}
              onPress={() => swipe("super")}
            >
              <Text style={styles.actionText}>Priority</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Like this role and queue an application"
              style={[styles.actionButton, styles.applyButton]}
              onPress={() => swipe("right")}
            >
              <Text style={[styles.actionText, styles.applyActionText]}>Like</Text>
            </Pressable>
          </View>
          <Text style={styles.hint}>Drag right to like, up for priority, or use the buttons.</Text>
        </>
      )}
    </View>
  );
}

/* ----------------------------- Matches ----------------------------- */

function Matches({ demoMode }: { demoMode: boolean }) {
  const [rows, setRows] = useState<{ match: { id: string; message: string }; job: Job }[]>([]);
  useEffect(() => {
    if (demoMode) return;
    apiJson<{ matches: typeof rows }>("/matches").then((d) => setRows(d.matches)).catch(() => {});
  }, [demoMode]);

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.screen}>
      <Text style={styles.eyebrow}>03 / Matches</Text>
      <Text style={styles.h2}>Applications in motion<Text style={{ color: c.accent }}>.</Text></Text>
      <Text style={styles.sub}>Submitted applications and recruiter replies appear here.</Text>
      {rows.length === 0 && <Text style={styles.sub}>No matches yet — keep swiping.</Text>}
      {rows.map(({ match, job }) => (
        <View key={match.id} style={styles.listCard}>
          <Text style={styles.company}>{job.company} — {job.role}</Text>
          <Text style={styles.sub}>{match.message}</Text>
        </View>
      ))}
    </ScrollView>
  );
}

/* ------------------------------ Styles ------------------------------ */

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: c.ink },
  shell: { flex: 1, margin: 8, overflow: "hidden", borderRadius: 28, borderCurve: "continuous", backgroundColor: c.background },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 12, backgroundColor: c.background },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: c.border },
  logo: { fontFamily: f.displaySemiBold, fontSize: 20, letterSpacing: -0.4, color: c.ink },
  demoBadge: { backgroundColor: c.ink, color: c.inkForeground, paddingHorizontal: 10, paddingVertical: 4, borderRadius: theme.radius.pill, fontFamily: f.sansMedium, fontSize: 10, letterSpacing: 1.2, overflow: "hidden" },
  screen: { flex: 1, padding: 20, gap: 14 },
  authScreen: { flexGrow: 1, padding: 24, paddingTop: 42, gap: 18 },
  authIntro: { gap: 14, marginBottom: 8 },
  trustLine: { color: c.mutedForeground, fontFamily: f.sansMedium, fontSize: 12, lineHeight: 18 },
  eyebrow: { fontFamily: f.sansMedium, fontSize: 11, letterSpacing: 1.8, textTransform: "uppercase", color: c.mutedForeground },
  h1: { fontFamily: f.displaySemiBold, fontSize: 44, letterSpacing: -2.1, color: c.foreground, lineHeight: 44 },
  h2: { fontFamily: f.displaySemiBold, fontSize: 26, letterSpacing: -0.8, color: c.foreground },
  sub: { fontFamily: f.sans, fontSize: 15, color: c.mutedForeground, lineHeight: 22 },
  input: { minHeight: 52, backgroundColor: c.card, borderWidth: 1, borderColor: c.inputBorder, borderRadius: theme.radius.input, borderCurve: "continuous", paddingHorizontal: 16, paddingVertical: 14, fontFamily: f.sans, fontSize: 15, color: c.foreground },
  primaryButton: { minHeight: 52, backgroundColor: c.ink, borderRadius: theme.radius.pill, paddingHorizontal: 20, paddingVertical: 15, alignItems: "center", justifyContent: "center" },
  primaryButtonText: { color: c.background, fontFamily: f.sansMedium, fontSize: 14 },
  link: { color: c.ink, fontFamily: f.sansMedium, fontSize: 13, textAlign: "center", paddingVertical: 6, textDecorationLine: "underline", textDecorationColor: c.accent },
  error: { color: c.destructive, fontFamily: f.sans, fontSize: 14 },
  notice: { backgroundColor: c.ink, color: c.inkForeground, padding: 14, borderRadius: theme.radius.input, fontFamily: f.sansMedium, fontSize: 13, overflow: "hidden" },
  cardFrame: { flex: 1, backgroundColor: c.ink, borderRadius: 30, borderCurve: "continuous", padding: 8, minHeight: 420 },
  card: { flex: 1, backgroundColor: c.card, borderRadius: 22, borderCurve: "continuous", padding: 18, gap: 14, borderWidth: 1, borderColor: c.border, minHeight: 404 },
  cardTop: { flexDirection: "row", alignItems: "center", gap: 14 },
  avatar: { width: 52, height: 52, borderRadius: 14, backgroundColor: c.ink, alignItems: "center", justifyContent: "center" },
  avatarText: { color: c.inkForeground, fontFamily: f.displaySemiBold, fontSize: 22 },
  company: { fontFamily: f.displaySemiBold, fontSize: 20, letterSpacing: -0.5, color: c.foreground },
  role: { fontFamily: f.sans, fontSize: 15, color: c.mutedForeground, marginTop: 2 },
  matchBadge: { backgroundColor: c.accent, color: c.accentForeground, fontFamily: f.sansSemiBold, paddingHorizontal: 10, paddingVertical: 5, borderRadius: theme.radius.pill, overflow: "hidden", fontSize: 12 },
  meta: { fontFamily: f.sansMedium, fontSize: 13, letterSpacing: 0.4, color: c.ink75 },
  pitch: { fontFamily: f.sans, fontSize: 17, lineHeight: 25, color: c.foreground },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { backgroundColor: c.muted, color: c.foreground, paddingHorizontal: 12, paddingVertical: 6, borderRadius: theme.radius.pill, fontFamily: f.sansMedium, fontSize: 12, overflow: "hidden" },
  perk: { color: c.mutedForeground, fontFamily: f.sansMedium, fontSize: 12 },
  source: { fontFamily: f.sans, fontSize: 12, color: c.mutedForeground, marginTop: "auto" },
  actions: { flexDirection: "row", gap: 8, marginTop: 8 },
  actionButton: { flex: 1, minHeight: 48, borderRadius: theme.radius.pill, borderCurve: "continuous", alignItems: "center", justifyContent: "center", backgroundColor: c.card, borderWidth: 1, borderColor: c.border },
  passButton: {},
  superButton: { backgroundColor: c.muted, borderColor: c.accent },
  applyButton: { backgroundColor: c.ink, borderColor: c.ink },
  actionText: { fontSize: 13, fontFamily: f.sansMedium, color: c.ink },
  applyActionText: { color: c.inkForeground },
  hint: { textAlign: "center", color: c.mutedForeground, fontFamily: f.sans, fontSize: 12 },
  tabBar: { flexDirection: "row", borderTopWidth: 1, borderTopColor: c.inkLine, backgroundColor: c.ink, paddingHorizontal: 6, paddingTop: 8, paddingBottom: 6, minHeight: 62 },
  tabButton: { flex: 1, minHeight: 44, alignItems: "center", justifyContent: "center", gap: 3 },
  tabDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: c.accent },
  tabDotHidden: { opacity: 0 },
  tabLabel: { fontFamily: f.sansMedium, fontSize: 12, color: c.inkMuted },
  tabLabelActive: { color: c.inkForeground },
  listCard: { backgroundColor: c.card, borderRadius: theme.radius.card, borderCurve: "continuous", padding: 16, gap: 6, borderWidth: 1, borderColor: c.border },
});
