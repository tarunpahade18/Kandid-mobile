import {
  parseResumeText,
  type ParsedProfile,
  type ProfileCertification,
  type ProfileEducation,
  type ProfileExperience,
  type ProfileProject,
  type RichProfile,
} from "@swipe-jobs/shared";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import React, { useEffect, useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { apiJson } from "./auth-client";
import { c, f, theme } from "./theme";

/**
 * LinkedIn-style profile page: headline, summary, skills, Projects,
 * Experience, Education, Certifications, links — all editable in-app.
 * Import via resume scan (paste text or upload PDF/DOCX/TXT) with a review
 * step; LinkedIn import stores the URL and routes to the export-scan path
 * (LinkedIn blocks scraping and their ToS forbids it — see README).
 */

const emptyProfile: RichProfile = {
  headline: "",
  summary: "",
  location: "",
  skills: [],
  projects: [],
  experience: [],
  education: [],
  certifications: [],
  resumeText: "",
  resumeUrl: "",
  linkedinUrl: "",
  githubUrl: "",
  portfolioUrl: "",
  desiredRoles: [],
  remoteOnly: false,
  minSalaryLpa: 0,
};

const demoProfile: RichProfile = {
  ...emptyProfile,
  headline: "React Native developer · building Bytestock AI",
  summary: "Mobile developer shipping finance and AI products. This is demo data — scan your resume or edit anything, then sign in to save for real.",
  location: "India",
  skills: ["React Native", "TypeScript", "Expo", "Node.js", "PostgreSQL"],
  projects: [
    {
      id: "demo-proj-1",
      title: "Bytestock AI",
      description: "Tracks disclosed congressional trades and institutional fund holdings.",
      tech: ["React Native", "TypeScript"],
      link: "https://apps.apple.com/in/app/bytestock-ai/id6800658359",
      date: "2026",
    },
    {
      id: "demo-proj-2",
      title: "Insect Catch",
      description: "Pokémon Go for insects — map spawns, net-timing catch, BugDex.",
      tech: ["React Native", "Expo"],
      link: "https://github.com/tarunpahade18/inscect-catch",
      date: "2026",
    },
  ],
  experience: [
    {
      id: "demo-exp-1",
      role: "Founder / Mobile Engineer",
      company: "Bytestock AI",
      location: "Remote",
      startDate: "2026",
      endDate: "Present",
      bullets: ["Shipped iOS app end to end", "Built marketing automation pipeline"],
    },
  ],
  education: [
    { id: "demo-edu-1", school: "Your University", degree: "B.E.", field: "Computer Engineering", startDate: "2019", endDate: "2023", description: "" },
  ],
  certifications: [
    { id: "demo-cert-1", name: "AWS Certified Cloud Practitioner", issuer: "Amazon Web Services", date: "2025", link: "" },
  ],
  githubUrl: "https://github.com/tarunpahade18",
};

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function normaliseUrl(value: string): string {
  const v = value.trim();
  if (!v) return "";
  return /^https?:\/\//i.test(v) ? v : `https://${v}`;
}

export function ProfileScreen({
  demoMode,
  name,
  onSignOut,
}: {
  demoMode: boolean;
  name: string;
  onSignOut: () => void;
}) {
  const [profile, setProfile] = useState<RichProfile>(demoMode ? demoProfile : emptyProfile);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  // Import state
  const [resumePaste, setResumePaste] = useState("");
  const [pendingImport, setPendingImport] = useState<{ parsed: ParsedProfile; resumeText: string } | null>(null);
  const [linkedinNotice, setLinkedinNotice] = useState("");
  // OPTIONAL Gmail (Composio) — opt-in only, never a signup gate.
  const [gmailConnected, setGmailConnected] = useState<boolean | null>(null);
  const [gmailNotice, setGmailNotice] = useState("");

  useEffect(() => {
    if (demoMode) return;
    apiJson<{ profile: Partial<RichProfile> | null }>("/profile")
      .then(({ profile: saved }) => {
        if (saved) setProfile({ ...emptyProfile, ...saved });
      })
      .catch(() => {});
  }, [demoMode]);

  const patch = (partial: Partial<RichProfile>) => setProfile((p) => ({ ...p, ...partial }));

  useEffect(() => {
    if (demoMode) return;
    apiJson<{ connected: boolean }>("/profile/gmail-status")
      .then((d) => setGmailConnected(d.connected))
      .catch(() => setGmailConnected(false));
  }, [demoMode]);

  async function connectGmail() {
    if (demoMode) { setGmailNotice("Demo mode — sign in to connect Gmail. It's optional either way."); return; }
    setBusy(true);
    try {
      const { connectUrl } = await apiJson<{ connectUrl: string }>("/profile/connect-gmail", { method: "POST" });
      await Linking.openURL(connectUrl);
      setGmailNotice("Finish authorising in the browser, then come back — we'll detect it automatically.");
      // Poll status until the connection lands (OAuth happens outside the app).
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        const d = await apiJson<{ connected: boolean }>("/profile/gmail-status").catch(() => null);
        if (d?.connected) { setGmailConnected(true); setGmailNotice("Gmail connected ✓ OTPs will be handled automatically."); break; }
      }
    } catch (e) {
      setGmailNotice(e instanceof Error ? e.message : "Couldn't start Gmail connect");
    } finally { setBusy(false); }
  }

  async function disconnectGmail() {
    await apiJson("/profile/connect-gmail", { method: "DELETE" }).catch(() => {});
    setGmailConnected(false);
    setGmailNotice("Gmail disconnected. OTPs will ask you in the Agent tab instead.");
  }

  async function save(next: RichProfile = profile) {
    const cleaned: RichProfile = {
      ...next,
      skills: next.skills.map((s) => s.trim()).filter(Boolean),
      linkedinUrl: normaliseUrl(next.linkedinUrl),
      githubUrl: normaliseUrl(next.githubUrl),
      portfolioUrl: normaliseUrl(next.portfolioUrl),
      resumeUrl: normaliseUrl(next.resumeUrl),
      projects: next.projects.filter((p) => p.title.trim()).map((p) => ({ ...p, link: normaliseUrl(p.link) })),
      experience: next.experience.filter((e) => e.role.trim() || e.company.trim()),
      education: next.education.filter((e) => e.school.trim()),
      certifications: next.certifications.filter((c) => c.name.trim()).map((c) => ({ ...c, link: normaliseUrl(c.link) })),
    };
    setProfile(cleaned);
    if (demoMode) {
      setNotice("Demo mode — edits live on this screen only. Sign in (with env/backend live) to save to Neon.");
      return;
    }
    setBusy(true);
    try {
      await apiJson("/profile", { method: "PUT", body: JSON.stringify(cleaned) });
      setNotice("Saved ✓ The VM tailors applications with these projects, experience and skills.");
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  /* ------------------------------ import ------------------------------ */

  async function scanPastedResume() {
    const text = resumePaste.trim();
    if (text.length < 40) {
      setNotice("Paste a bit more of your resume first (at least a few lines).");
      return;
    }
    setBusy(true);
    try {
      if (demoMode) {
        setPendingImport({ parsed: parseResumeText(text), resumeText: text });
      } else {
        try {
          const data = await apiJson<{ parsed: ParsedProfile; resumeText: string }>("/profile/import-resume", {
            method: "POST",
            body: JSON.stringify({ text }),
          });
          setPendingImport(data);
        } catch {
          // Backend unreachable — same parser runs locally.
          setPendingImport({ parsed: parseResumeText(text), resumeText: text });
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function pickResumeFile() {
    setBusy(true);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "text/plain", "text/markdown"],
        copyToCacheDirectory: true,
      });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      if (asset.size && asset.size > 6 * 1024 * 1024) {
        setNotice("That file is over 6 MB — try a smaller resume file.");
        return;
      }
      const isText = /\.(txt|md|text)$/i.test(asset.name);
      if (demoMode && !isText) {
        setNotice("Demo mode can scan TXT files locally. PDF/DOCX scanning needs the API (sign in with backend live) — or paste the text below.");
        return;
      }
      if (isText) {
        const text = await FileSystem.readAsStringAsync(asset.uri);
        setResumePaste(text);
        setPendingImport({ parsed: parseResumeText(text), resumeText: text });
        return;
      }
      const base64 = await FileSystem.readAsStringAsync(asset.uri, { encoding: FileSystem.EncodingType.Base64 });
      const data = await apiJson<{ parsed: ParsedProfile; resumeText: string }>("/profile/import-resume-file", {
        method: "POST",
        body: JSON.stringify({ fileName: asset.name, base64 }),
      });
      setPendingImport(data);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Couldn't read that file.");
    } finally {
      setBusy(false);
    }
  }

  function applyImport(mode: "merge" | "replace") {
    if (!pendingImport) return;
    const { parsed, resumeText } = pendingImport;
    const dedupe = <T,>(existing: T[], incoming: T[], key: (item: T) => string): T[] => {
      const seen = new Set(existing.map((i) => key(i).toLowerCase()));
      return [...existing, ...incoming.filter((i) => !seen.has(key(i).toLowerCase()))];
    };
    const next: RichProfile =
      mode === "replace"
        ? {
            ...profile,
            headline: parsed.headline || profile.headline,
            summary: parsed.summary || profile.summary,
            location: parsed.location || profile.location,
            skills: parsed.skills.length ? parsed.skills : profile.skills,
            projects: parsed.projects,
            experience: parsed.experience,
            education: parsed.education,
            certifications: parsed.certifications,
            linkedinUrl: parsed.linkedinUrl || profile.linkedinUrl,
            githubUrl: parsed.githubUrl || profile.githubUrl,
            portfolioUrl: parsed.portfolioUrl || profile.portfolioUrl,
            resumeText,
          }
        : {
            ...profile,
            headline: profile.headline || parsed.headline,
            summary: profile.summary || parsed.summary,
            location: profile.location || parsed.location,
            skills: [...new Set([...profile.skills, ...parsed.skills])].slice(0, 40),
            projects: dedupe(profile.projects, parsed.projects, (p) => p.title),
            experience: dedupe(profile.experience, parsed.experience, (e) => `${e.role}@${e.company}`),
            education: dedupe(profile.education, parsed.education, (e) => e.school),
            certifications: dedupe(profile.certifications, parsed.certifications, (c) => c.name),
            linkedinUrl: profile.linkedinUrl || parsed.linkedinUrl,
            githubUrl: profile.githubUrl || parsed.githubUrl,
            portfolioUrl: profile.portfolioUrl || parsed.portfolioUrl,
            resumeText,
          };
    setPendingImport(null);
    setResumePaste("");
    void save(next);
    setNotice(
      mode === "merge"
        ? "Imported ✓ Merged into your profile — review each section below and tweak anything the scan got wrong."
        : "Imported ✓ Sections replaced from your resume — review below and tweak anything the scan got wrong.",
    );
  }

  async function importLinkedIn() {
    const url = normaliseUrl(profile.linkedinUrl);
    if (!/linkedin\.com\//i.test(url)) {
      setLinkedinNotice("Paste your LinkedIn profile URL first (linkedin.com/in/…).");
      return;
    }
    patch({ linkedinUrl: url });
    const explanation =
      "LinkedIn blocks profile scraping (and their ToS forbids it), so we can't pull your data from the URL directly — and we never ask for your LinkedIn password. " +
      "What works: on LinkedIn open your profile → More → Save to PDF, then upload that PDF with “Scan resume file” above (or paste its text). We parse that export into Projects / Experience / Education / Certifications automatically.";
    if (demoMode) {
      setLinkedinNotice(`URL saved locally. ${explanation}`);
      return;
    }
    setBusy(true);
    try {
      const data = await apiJson<{ message: string }>("/profile/import-linkedin", {
        method: "POST",
        body: JSON.stringify({ linkedinUrl: url }),
      });
      setLinkedinNotice(data.message);
    } catch {
      setLinkedinNotice(`URL kept on your profile. ${explanation}`);
    } finally {
      setBusy(false);
    }
  }

  /* ------------------------------ render ------------------------------ */

  const initials = name.split(" ").map((w) => w[0]).slice(0, 2).join("").toUpperCase() || "K";

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.screen} keyboardShouldPersistTaps="handled">
      {/* Header card */}
      <View style={styles.headerCard}>
        <View style={styles.avatar}>
          <Text style={styles.avatarText}>{initials}</Text>
        </View>
        <Text style={styles.profileEyebrow}>04 / Profile</Text>
        <Text style={styles.name}>{name}</Text>
        <TextInput
          style={styles.headlineInput}
          placeholder="Headline (e.g. React Native dev · building Bytestock AI)" placeholderTextColor={c.mutedForeground}
          value={profile.headline}
          onChangeText={(headline) => patch({ headline })}
        />
        <TextInput
          style={styles.smallInput}
          placeholder="Location (e.g. Pune, India · Remote)" placeholderTextColor={c.mutedForeground}
          value={profile.location}
          onChangeText={(location) => patch({ location })}
        />
        <Text style={styles.sub}>This page is what the shared VM uses to tailor every application.</Text>
      </View>

      {!!notice && <Text style={styles.notice}>{notice}</Text>}

      {/* Import card */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Resume</Text>
        <Text style={styles.sub}>
          Upload a PDF/DOCX/TXT or paste the text — we pull out projects, experience, education, certifications and
          skills for you to review before anything is saved.
        </Text>
        <Pressable style={styles.secondaryButton} onPress={pickResumeFile} disabled={busy}>
          <Text style={styles.secondaryButtonText}>{busy ? "Scanning..." : "Choose resume file (PDF, DOCX, TXT)"}</Text>
        </Pressable>
        <TextInput
          style={[styles.input, styles.multiline]}
          placeholder="…or paste your resume text here" placeholderTextColor={c.mutedForeground}
          value={resumePaste}
          onChangeText={setResumePaste}
          multiline
        />
        <Pressable style={styles.primaryButton} onPress={scanPastedResume} disabled={busy}>
          <Text style={styles.primaryButtonText}>Scan pasted resume</Text>
        </Pressable>

        {pendingImport && (
          <View style={styles.importPreview}>
            <Text style={styles.previewTitle}>Found in your resume:</Text>
            <Text style={styles.sub}>
              {pendingImport.parsed.projects.length} projects · {pendingImport.parsed.experience.length} experience ·{" "}
              {pendingImport.parsed.education.length} education · {pendingImport.parsed.certifications.length}{" "}
              certifications · {pendingImport.parsed.skills.length} skills
              {pendingImport.parsed.headline ? `\nHeadline: ${pendingImport.parsed.headline}` : ""}
            </Text>
            {pendingImport.parsed.projects.slice(0, 4).map((p) => (
              <Text key={p.id} style={styles.previewLine}>- {p.title}</Text>
            ))}
            {pendingImport.parsed.experience.slice(0, 4).map((e) => (
              <Text key={e.id} style={styles.previewLine}>- {e.role}{e.company ? ` · ${e.company}` : ""}</Text>
            ))}
            <View style={styles.row}>
              <Pressable style={[styles.primaryButton, styles.flex]} onPress={() => applyImport("merge")}>
                <Text style={styles.primaryButtonText}>Merge into profile</Text>
              </Pressable>
              <Pressable style={[styles.secondaryButton, styles.flex]} onPress={() => applyImport("replace")}>
                <Text style={styles.secondaryButtonText}>Replace sections</Text>
              </Pressable>
            </View>
            <Pressable onPress={() => setPendingImport(null)}>
              <Text style={styles.link}>Discard scan</Text>
            </Pressable>
          </View>
        )}
      </View>

      {/* LinkedIn card */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>LinkedIn</Text>
        <TextInput
          style={styles.input}
          placeholder="linkedin.com/in/your-name" placeholderTextColor={c.mutedForeground}
          autoCapitalize="none"
          value={profile.linkedinUrl}
          onChangeText={(linkedinUrl) => patch({ linkedinUrl })}
        />
        <Pressable style={styles.secondaryButton} onPress={importLinkedIn} disabled={busy}>
          <Text style={styles.secondaryButtonText}>Import from LinkedIn</Text>
        </Pressable>
        {!!linkedinNotice && <Text style={styles.infoBox}>{linkedinNotice}</Text>}
      </View>

      {/* OPTIONAL Gmail for OTPs — opt-in, app works fully without it */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Email codes</Text>
        <Text style={styles.sub}>
          Only if you want: connect Gmail and the agent fetches email OTPs during applications by itself.
          Skip it and nothing breaks — when a site asks for a code, the application pauses and you type it in the Agent tab.
        </Text>
        {gmailConnected ? (
          <>
            <Text style={styles.sub}> Gmail connected — OTPs handled automatically.</Text>
            <Pressable style={styles.secondaryButton} onPress={disconnectGmail} disabled={busy}>
              <Text style={styles.secondaryButtonText}>Disconnect Gmail</Text>
            </Pressable>
          </>
        ) : (
          <Pressable style={styles.secondaryButton} onPress={connectGmail} disabled={busy}>
            <Text style={styles.secondaryButtonText}>{busy ? "Opening…" : "Connect Gmail for OTPs"}</Text>
          </Pressable>
        )}
        {!!gmailNotice && <Text style={styles.infoBox}>{gmailNotice}</Text>}
      </View>

      {/* About + skills */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>About</Text>
        <TextInput
          style={[styles.input, styles.multiline]}
          placeholder="Short summary — who you are, what you build, what you want next." placeholderTextColor={c.mutedForeground}
          value={profile.summary}
          onChangeText={(summary) => patch({ summary })}
          multiline
        />
        <Text style={styles.sectionTitle}>Skills</Text>
        <View style={styles.chips}>
          {profile.skills.map((s) => (
            <Text key={s} style={styles.chip}>{s}</Text>
          ))}
          {profile.skills.length === 0 && <Text style={styles.sub}>No skills yet — scan a resume or add below.</Text>}
        </View>
        <TextInput
          style={styles.input}
          placeholder="Skills, comma separated" placeholderTextColor={c.mutedForeground}
          value={profile.skills.join(", ")}
          onChangeText={(text) => patch({ skills: text.split(",").map((s) => s.trim()).filter(Boolean) })}
        />
      </View>

      {/* Projects */}
      <Section
        title="Projects"
        emptyText="No projects yet — add your best work, the VM cites it in cover notes."
        onAdd={() => {
          const item: ProfileProject = { id: uid("proj"), title: "", description: "", tech: [], link: "", date: "" };
          patch({ projects: [item, ...profile.projects] });
          setEditingId(item.id);
        }}
      >
        {profile.projects.map((project) => (
          <EntryCard
            key={project.id}
            title={project.title || "Untitled project"}
            subtitle={[project.date, project.tech.join(" · ")].filter(Boolean).join("  ·  ")}
            body={project.description}
            link={project.link}
            editing={editingId === project.id}
            onEdit={() => setEditingId(editingId === project.id ? null : project.id)}
            onDelete={() => patch({ projects: profile.projects.filter((p) => p.id !== project.id) })}
          >
            <Field label="Title" value={project.title} onChange={(title) => updateProject(project.id, { title })} />
            <Field label="Description" value={project.description} multiline onChange={(description) => updateProject(project.id, { description })} />
            <Field
              label="Tech (comma separated)"
              value={project.tech.join(", ")}
              onChange={(text) => updateProject(project.id, { tech: text.split(",").map((s) => s.trim()).filter(Boolean) })}
            />
            <Field label="Link" value={project.link} autoCapitalize="none" onChange={(link) => updateProject(project.id, { link })} />
            <Field label="Date" value={project.date} onChange={(date) => updateProject(project.id, { date })} />
          </EntryCard>
        ))}
      </Section>

      {/* Experience */}
      <Section
        title="Experience"
        emptyText="No experience yet."
        onAdd={() => {
          const item: ProfileExperience = { id: uid("exp"), role: "", company: "", location: "", startDate: "", endDate: "", bullets: [] };
          patch({ experience: [item, ...profile.experience] });
          setEditingId(item.id);
        }}
      >
        {profile.experience.map((exp) => (
          <EntryCard
            key={exp.id}
            title={[exp.role, exp.company].filter(Boolean).join(" · ") || "Untitled role"}
            subtitle={[[exp.startDate, exp.endDate].filter(Boolean).join(" – "), exp.location].filter(Boolean).join("  ·  ")}
            body={exp.bullets.map((b) => `• ${b}`).join("\n")}
            editing={editingId === exp.id}
            onEdit={() => setEditingId(editingId === exp.id ? null : exp.id)}
            onDelete={() => patch({ experience: profile.experience.filter((e) => e.id !== exp.id) })}
          >
            <Field label="Role" value={exp.role} onChange={(role) => updateExperience(exp.id, { role })} />
            <Field label="Company" value={exp.company} onChange={(company) => updateExperience(exp.id, { company })} />
            <Field label="Location" value={exp.location} onChange={(location) => updateExperience(exp.id, { location })} />
            <View style={styles.row}>
              <View style={styles.flex}><Field label="Start" value={exp.startDate} onChange={(startDate) => updateExperience(exp.id, { startDate })} /></View>
              <View style={styles.flex}><Field label="End" value={exp.endDate} onChange={(endDate) => updateExperience(exp.id, { endDate })} /></View>
            </View>
            <Field
              label="Highlights (one per line)"
              value={exp.bullets.join("\n")}
              multiline
              onChange={(text) => updateExperience(exp.id, { bullets: text.split("\n").map((s) => s.trim()).filter(Boolean) })}
            />
          </EntryCard>
        ))}
      </Section>

      {/* Education */}
      <Section
        title="Education"
        emptyText="No education yet."
        onAdd={() => {
          const item: ProfileEducation = { id: uid("edu"), school: "", degree: "", field: "", startDate: "", endDate: "", description: "" };
          patch({ education: [item, ...profile.education] });
          setEditingId(item.id);
        }}
      >
        {profile.education.map((edu) => (
          <EntryCard
            key={edu.id}
            title={edu.school || "Untitled school"}
            subtitle={[[edu.degree, edu.field].filter(Boolean).join(" · "), [edu.startDate, edu.endDate].filter(Boolean).join(" – ")].filter(Boolean).join("  ·  ")}
            body={edu.description}
            editing={editingId === edu.id}
            onEdit={() => setEditingId(editingId === edu.id ? null : edu.id)}
            onDelete={() => patch({ education: profile.education.filter((e) => e.id !== edu.id) })}
          >
            <Field label="School / university" value={edu.school} onChange={(school) => updateEducation(edu.id, { school })} />
            <Field label="Degree" value={edu.degree} onChange={(degree) => updateEducation(edu.id, { degree })} />
            <Field label="Field of study" value={edu.field} onChange={(field) => updateEducation(edu.id, { field })} />
            <View style={styles.row}>
              <View style={styles.flex}><Field label="Start" value={edu.startDate} onChange={(startDate) => updateEducation(edu.id, { startDate })} /></View>
              <View style={styles.flex}><Field label="End" value={edu.endDate} onChange={(endDate) => updateEducation(edu.id, { endDate })} /></View>
            </View>
            <Field label="Notes" value={edu.description} multiline onChange={(description) => updateEducation(edu.id, { description })} />
          </EntryCard>
        ))}
      </Section>

      {/* Certifications */}
      <Section
        title="Certifications"
        emptyText="No certifications yet."
        onAdd={() => {
          const item: ProfileCertification = { id: uid("cert"), name: "", issuer: "", date: "", link: "" };
          patch({ certifications: [item, ...profile.certifications] });
          setEditingId(item.id);
        }}
      >
        {profile.certifications.map((cert) => (
          <EntryCard
            key={cert.id}
            title={cert.name || "Untitled certification"}
            subtitle={[cert.issuer, cert.date].filter(Boolean).join("  ·  ")}
            link={cert.link}
            editing={editingId === cert.id}
            onEdit={() => setEditingId(editingId === cert.id ? null : cert.id)}
            onDelete={() => patch({ certifications: profile.certifications.filter((c) => c.id !== cert.id) })}
          >
            <Field label="Name" value={cert.name} onChange={(name) => updateCertification(cert.id, { name })} />
            <Field label="Issuer" value={cert.issuer} onChange={(issuer) => updateCertification(cert.id, { issuer })} />
            <Field label="Date issued" value={cert.date} onChange={(date) => updateCertification(cert.id, { date })} />
            <Field label="Credential link" value={cert.link} autoCapitalize="none" onChange={(link) => updateCertification(cert.id, { link })} />
          </EntryCard>
        ))}
      </Section>

      {/* Links + preferences */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Links</Text>
        <Field label="GitHub" value={profile.githubUrl} autoCapitalize="none" onChange={(githubUrl) => patch({ githubUrl })} />
        <Field label="Portfolio" value={profile.portfolioUrl} autoCapitalize="none" onChange={(portfolioUrl) => patch({ portfolioUrl })} />
        <Field label="Resume URL (PDF link)" value={profile.resumeUrl} autoCapitalize="none" onChange={(resumeUrl) => patch({ resumeUrl })} />
        <Text style={styles.sectionTitle}>Job preferences</Text>
        <Field
          label="Desired roles (comma separated)"
          value={profile.desiredRoles.join(", ")}
          onChange={(text) => patch({ desiredRoles: text.split(",").map((s) => s.trim()).filter(Boolean) })}
        />
        <Field
          label="Minimum salary (₹ LPA, 0 = any)"
          value={String(profile.minSalaryLpa || "")}
          keyboardType="numeric"
          onChange={(text) => patch({ minSalaryLpa: Number(text.replace(/[^0-9.]/g, "")) || 0 })}
        />
        <Pressable style={styles.secondaryButton} onPress={() => patch({ remoteOnly: !profile.remoteOnly })}>
          <Text style={styles.secondaryButtonText}>{profile.remoteOnly ? "Remote only: ON" : "Remote only: OFF"}</Text>
        </Pressable>
      </View>

      <Pressable style={styles.primaryButton} onPress={() => void save()} disabled={busy}>
        <Text style={styles.primaryButtonText}>{busy ? "Saving…" : "Save profile"}</Text>
      </Pressable>
      <Pressable onPress={onSignOut}>
        <Text style={styles.link}>Sign out</Text>
      </Pressable>
    </ScrollView>
  );

  function updateProject(id: string, partial: Partial<ProfileProject>) {
    patch({ projects: profile.projects.map((p) => (p.id === id ? { ...p, ...partial } : p)) });
  }
  function updateExperience(id: string, partial: Partial<ProfileExperience>) {
    patch({ experience: profile.experience.map((e) => (e.id === id ? { ...e, ...partial } : e)) });
  }
  function updateEducation(id: string, partial: Partial<ProfileEducation>) {
    patch({ education: profile.education.map((e) => (e.id === id ? { ...e, ...partial } : e)) });
  }
  function updateCertification(id: string, partial: Partial<ProfileCertification>) {
    patch({ certifications: profile.certifications.map((c) => (c.id === id ? { ...c, ...partial } : c)) });
  }
}

/* ------------------------------ pieces ------------------------------ */

function Section({
  title,
  emptyText,
  onAdd,
  children,
}: {
  title: string;
  emptyText: string;
  onAdd: () => void;
  children: React.ReactNode;
}) {
  const hasChildren = React.Children.count(children) > 0;
  return (
    <View style={styles.card}>
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>{title}</Text>
        <Pressable onPress={onAdd} style={styles.addButton}>
          <Text style={styles.addButtonText}>＋ Add</Text>
        </Pressable>
      </View>
      {!hasChildren && <Text style={styles.sub}>{emptyText}</Text>}
      {children}
    </View>
  );
}

function EntryCard({
  title,
  subtitle,
  body,
  link,
  editing,
  onEdit,
  onDelete,
  children,
}: {
  title: string;
  subtitle?: string;
  body?: string;
  link?: string;
  editing: boolean;
  onEdit: () => void;
  onDelete: () => void;
  children: React.ReactNode;
}) {
  return (
    <View style={styles.entry}>
      <View style={styles.entryHeader}>
        <View style={styles.flex}>
          <Text style={styles.entryTitle}>{title}</Text>
          {!!subtitle && <Text style={styles.entrySubtitle}>{subtitle}</Text>}
        </View>
        <Pressable onPress={onEdit}>
          <Text style={styles.editText}>{editing ? "Done" : "Edit"}</Text>
        </Pressable>
      </View>
      {!editing && !!body && <Text style={styles.entryBody}>{body}</Text>}
      {!editing && !!link && (
        <Pressable onPress={() => Linking.openURL(normaliseUrl(link)).catch(() => {})}>
          <Text style={styles.entryLink}>{link}</Text>
        </Pressable>
      )}
      {editing && (
        <View style={{ gap: 10 }}>
          {children}
          <Pressable onPress={onDelete}>
            <Text style={styles.deleteText}>Delete this entry</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

function Field({
  label,
  value,
  onChange,
  multiline,
  autoCapitalize,
  keyboardType,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  multiline?: boolean;
  autoCapitalize?: "none" | "sentences";
  keyboardType?: "default" | "numeric";
}) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        style={[styles.input, multiline && styles.multiline]}
        value={value}
        onChangeText={onChange}
        multiline={multiline}
        autoCapitalize={autoCapitalize}
        keyboardType={keyboardType}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { padding: 20, gap: 14 },
  headerCard: { backgroundColor: c.ink, borderRadius: theme.radius.panel, borderCurve: "continuous", padding: 22, gap: 10, borderWidth: 1, borderColor: c.inkLine },
  avatar: { width: 60, height: 60, borderRadius: 30, backgroundColor: c.accent, alignItems: "center", justifyContent: "center" },
  avatarText: { color: c.accentForeground, fontFamily: f.displaySemiBold, fontSize: 24 },
  profileEyebrow: { color: c.inkMuted, fontFamily: f.sansMedium, fontSize: 11, letterSpacing: 1.6, textTransform: "uppercase" },
  name: { fontFamily: f.displaySemiBold, fontSize: 26, letterSpacing: -0.7, color: c.inkForeground },
  headlineInput: { minHeight: 48, backgroundColor: c.inkInput, color: c.inkForeground, borderRadius: theme.radius.input, borderCurve: "continuous", paddingHorizontal: 14, paddingVertical: 12, fontFamily: f.sans, fontSize: 15 },
  smallInput: { minHeight: 44, backgroundColor: c.inkInput, color: c.inkForeground, borderRadius: theme.radius.input, borderCurve: "continuous", paddingHorizontal: 14, paddingVertical: 10, fontFamily: f.sans, fontSize: 14 },
  card: { backgroundColor: c.card, borderRadius: theme.radius.card, borderCurve: "continuous", padding: 18, gap: 14, borderWidth: 1, borderColor: c.border },
  sectionHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  sectionTitle: { fontFamily: f.displaySemiBold, fontSize: 18, letterSpacing: -0.4, color: c.foreground },
  addButton: { minHeight: 44, backgroundColor: c.ink, paddingHorizontal: 16, paddingVertical: 11, borderRadius: theme.radius.pill, justifyContent: "center" },
  addButtonText: { color: c.background, fontFamily: f.sansMedium, fontSize: 12 },
  sub: { fontFamily: f.sans, fontSize: 14, color: c.mutedForeground, lineHeight: 20 },
  input: { minHeight: 50, backgroundColor: c.card, borderWidth: 1, borderColor: c.inputBorder, borderRadius: theme.radius.input, borderCurve: "continuous", paddingHorizontal: 16, paddingVertical: 13, fontFamily: f.sans, fontSize: 15, color: c.foreground },
  multiline: { minHeight: 84, textAlignVertical: "top" },
  primaryButton: { minHeight: 52, backgroundColor: c.ink, borderRadius: theme.radius.pill, paddingHorizontal: 18, paddingVertical: 14, alignItems: "center", justifyContent: "center" },
  primaryButtonText: { color: c.background, fontFamily: f.sansMedium, fontSize: 14 },
  secondaryButton: { minHeight: 48, backgroundColor: c.muted, borderRadius: theme.radius.pill, paddingHorizontal: 16, paddingVertical: 12, alignItems: "center", justifyContent: "center" },
  secondaryButtonText: { color: c.foreground, fontFamily: f.sansMedium, fontSize: 13 },
  link: { color: c.ink, fontFamily: f.sansMedium, fontSize: 13, textAlign: "center", paddingVertical: 6, textDecorationLine: "underline", textDecorationColor: c.accent },
  notice: { backgroundColor: c.ink, color: c.inkForeground, padding: 14, borderRadius: theme.radius.input, fontFamily: f.sansMedium, fontSize: 13, overflow: "hidden" },
  infoBox: { backgroundColor: c.muted, color: c.mutedForeground, padding: 14, borderRadius: theme.radius.input, fontFamily: f.sans, fontSize: 13, lineHeight: 19, overflow: "hidden" },
  importPreview: { backgroundColor: c.background, borderRadius: 16, borderCurve: "continuous", padding: 14, gap: 8, borderWidth: 1, borderColor: c.border },
  previewTitle: { fontFamily: f.displaySemiBold, fontSize: 15, color: c.foreground },
  previewLine: { fontFamily: f.sans, fontSize: 14, color: c.foreground },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { backgroundColor: c.muted, color: c.foreground, paddingHorizontal: 12, paddingVertical: 6, borderRadius: theme.radius.pill, fontFamily: f.sansMedium, fontSize: 12, overflow: "hidden" },
  entry: { borderTopWidth: 1, borderTopColor: c.border, paddingTop: 12, gap: 6 },
  entryHeader: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  entryTitle: { fontFamily: f.displaySemiBold, fontSize: 16, letterSpacing: -0.3, color: c.foreground },
  entrySubtitle: { fontFamily: f.sans, fontSize: 13, color: c.mutedForeground, marginTop: 2 },
  entryBody: { fontFamily: f.sans, fontSize: 14, color: c.mutedForeground, lineHeight: 20 },
  entryLink: { fontFamily: f.sansMedium, fontSize: 13, color: c.accent },
  editText: { color: c.ink, fontFamily: f.sansSemiBold, fontSize: 13, paddingVertical: 2, textDecorationLine: "underline", textDecorationColor: c.accent },
  deleteText: { color: c.destructive, fontFamily: f.sansMedium, fontSize: 13, paddingVertical: 4 },
  fieldLabel: { fontFamily: f.sansMedium, fontSize: 11, color: c.mutedForeground, textTransform: "uppercase", letterSpacing: 1.4 },
  row: { flexDirection: "row", gap: 10 },
  flex: { flex: 1 },
});
