import type { RichProfile } from "@swipe-jobs/shared";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import React, { useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { apiJson } from "./auth-client";
import { c, f, theme } from "./theme";

export function ResumeOnboarding({ onComplete }: { onComplete: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [profile, setProfile] = useState<RichProfile | null>(null);

  async function upload() {
    setError("");
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "text/plain"],
        copyToCacheDirectory: true,
      });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      if (asset.size && asset.size > 6 * 1024 * 1024) throw new Error("Choose a resume under 6 MB.");
      setBusy(true);
      const base64 = await FileSystem.readAsStringAsync(asset.uri, { encoding: FileSystem.EncodingType.Base64 });
      const data = await apiJson<{ profile: RichProfile }>("/profile/onboard-resume", {
        method: "POST",
        body: JSON.stringify({ fileName: asset.name, base64 }),
      });
      setProfile(data.profile);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't scan your resume.");
    } finally { setBusy(false); }
  }

  return <ScrollView contentContainerStyle={styles.screen}>
    <Text style={styles.eyebrow}>01 / Set up your profile</Text>
    <Text style={styles.heading}>Start with your resume<Text style={{ color: c.accent }}>.</Text></Text>
    <Text style={styles.body}>Upload a PDF, DOCX, or TXT resume to continue. AI will fill in your experience, education, skills, and projects. Review and edit every field after upload.</Text>
    {profile ? <View style={styles.card}>
      <Text style={styles.cardTitle}>Profile saved</Text>
      <Text style={styles.body}>{profile.headline || "Your resume has been added."}</Text>
      <Text style={styles.body}>{profile.skills.length} skills · {profile.experience.length} roles · {profile.education.length} education entries</Text>
      <Pressable style={styles.button} onPress={onComplete}><Text style={styles.buttonText}>Review and edit details</Text></Pressable>
    </View> : <>
      <Pressable style={[styles.button, busy && styles.disabled]} onPress={upload} disabled={busy}>
        {busy ? <ActivityIndicator color={c.inkForeground} /> : <Text style={styles.buttonText}>Choose resume</Text>}
      </Pressable>
    </>}
    {!!error && <Text style={styles.error}>{error}</Text>}
  </ScrollView>;
}

const styles = StyleSheet.create({
  screen: { flexGrow: 1, padding: 24, paddingTop: 48, gap: 20, backgroundColor: c.background },
  eyebrow: { color: c.mutedForeground, fontFamily: f.sansMedium, fontSize: 11, letterSpacing: 1.8, textTransform: "uppercase" },
  heading: { color: c.ink, fontFamily: f.displaySemiBold, fontSize: 42, letterSpacing: -2, lineHeight: 46 },
  body: { color: c.mutedForeground, fontFamily: f.sans, fontSize: 15, lineHeight: 23 },
  button: { minHeight: 52, borderRadius: theme.radius.pill, backgroundColor: c.ink, alignItems: "center", justifyContent: "center", paddingHorizontal: 20 },
  buttonText: { color: c.inkForeground, fontFamily: f.sansMedium, fontSize: 14 },
  disabled: { opacity: 0.6 },
  error: { color: c.destructive, fontFamily: f.sans, fontSize: 14 },
  card: { backgroundColor: c.card, borderColor: c.border, borderWidth: 1, borderRadius: theme.radius.card, padding: 20, gap: 14 },
  cardTitle: { color: c.ink, fontFamily: f.displaySemiBold, fontSize: 22 },
});
