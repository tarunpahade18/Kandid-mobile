/**
 * Kandid theme — extracted exactly from https://v0-kandid-ai.vercel.app
 * (CSS custom properties in its stylesheet, checked 2026-12-24).
 *
 * Editorial warm-cream / ink / orange:
 *   --background #f2f1ed   --card #f9f8f4        --foreground #121311
 *   --ink #0e0f0d          --ink-foreground #f5f3ef   --ink-muted #b5b4b1
 *   --accent #ff5939       --muted #e7e6e1       --muted-foreground #575752
 *   --border #1a1b18 @14%  --input #1a1b18 @18%  --destructive #e40014
 *   --radius 1.25rem (20px)
 * Type: Geist (body) + Inter Tight (display headings, tight tracking).
 * Buttons: ink pill, cream text, 13–14px medium. Labels: uppercase,
 * letter-spaced (0.08–0.16em), numbered "01 / …" section markers.
 * Dark panels: ink card, radius 26, soft deep shadow.
 */
export const theme = {
  colors: {
    background: "#f2f1ed",
    card: "#f9f8f4",
    foreground: "#121311",
    ink: "#0e0f0d",
    inkForeground: "#f5f3ef",
    inkMuted: "#b5b4b1",
    accent: "#ff5939",
    accentForeground: "#0e0f0d",
    muted: "#e7e6e1",
    mutedForeground: "#575752",
    secondary: "#e7e6e1",
    border: "rgba(26,27,24,0.14)",
    inputBorder: "rgba(26,27,24,0.18)",
    destructive: "#e40014",
    /** ink at 75% — nav / secondary text on cream */
    ink75: "rgba(14,15,13,0.75)",
    /** ink-foreground at 10% — hairlines on dark panels */
    inkLine: "rgba(245,243,239,0.10)",
    /** ink-foreground at 12% — inputs on dark panels */
    inkInput: "rgba(245,243,239,0.12)",
  },
  fonts: {
    /** Geist — body/UI */
    sans: "Geist-Regular",
    sansMedium: "Geist-Medium",
    sansSemiBold: "Geist-SemiBold",
    /** Inter Tight — display headings */
    display: "InterTight_500Medium",
    displaySemiBold: "InterTight_600SemiBold",
    displayBold: "InterTight_700Bold",
  },
  radius: {
    /** --radius: 1.25rem */
    base: 20,
    card: 20,
    panel: 26,
    input: 14,
    pill: 999,
  },
  shadow: {
    card: {
      shadowColor: "#0c0e0b",
      shadowOpacity: 0.45,
      shadowRadius: 30,
      shadowOffset: { width: 0, height: 20 },
      elevation: 6,
    },
    panel: {
      shadowColor: "#070907",
      shadowOpacity: 0.78,
      shadowRadius: 45,
      shadowOffset: { width: 0, height: 24 },
      elevation: 10,
    },
  },
} as const;

export const c = theme.colors;
export const f = theme.fonts;
