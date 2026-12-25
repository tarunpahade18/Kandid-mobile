/**
 * Real application submitter via Browser Use Cloud (v4 API).
 *
 * Mirrors apps/worker-py's live-cloud mode: create a workspace, upload the
 * candidate's resume PDF, start a cloud browser run instructed to fill and
 * submit the employer's own application form, then wait for the run and
 * require an on-page SUBMISSION_CONFIRMED marker before reporting success.
 */
import { buildResumePdf } from "./resume-pdf";
import type { ApplyInput, ApplyResult } from "./apply";

const BASE_URL = process.env.BROWSER_USE_BASE_URL ?? "https://api.browser-use.com/api/v4";
const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);

interface UploadResponseItem {
  id: string;
  name?: string;
  storedName?: string;
  path?: string;
  uploadUrl?: string;
}
interface RunCreateResponse {
  id: string;
}
interface RunStatusResponse {
  status: string;
}
interface RunSummary {
  id: string;
  status: string;
  result?: string | null;
  error?: string | null;
  errorMessage?: string | null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function authHeaders(apiKey: string, json = false): Record<string, string> {
  return {
    "X-Browser-Use-API-Key": apiKey,
    Accept: "application/json",
    ...(json ? { "Content-Type": "application/json" } : {}),
  };
}

function retryDelayMs(res: Response, attempt: number): number {
  const raw = res.headers.get("retry-after")?.trim();
  if (raw && /^\d+$/.test(raw)) return Math.min(Number(raw) * 1000, 60_000);
  return Math.min(1000 * 2 ** attempt, 15_000);
}

async function api<T>(
  path: string,
  apiKey: string,
  init: { method?: string; body?: string } = {},
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${BASE_URL}${path}`, {
        method: init.method ?? "GET",
        headers: authHeaders(apiKey, Boolean(init.body)),
        body: init.body,
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      lastError = error;
      if (attempt < 3) {
        await sleep(Math.min(1000 * 2 ** attempt, 10_000));
        continue;
      }
      throw error;
    }
    if (res.ok) {
      if (res.status === 204) return undefined as T;
      return (await res.json()) as T;
    }
    const text = await res.text().catch(() => "");
    if ((res.status === 429 || res.status === 503) && attempt < 3) {
      await sleep(retryDelayMs(res, attempt));
      continue;
    }
    throw new Error(`Browser Use ${init.method ?? "GET"} ${path} failed (HTTP ${res.status}): ${text.slice(0, 300)}`);
  }
  throw lastError instanceof Error ? lastError : new Error("Browser Use request failed");
}

async function uploadResume(
  apiKey: string,
  workspaceId: string,
  fileName: string,
  contentType: string,
  buffer: Buffer,
): Promise<{ id: string; label: string } | null> {
  const presign = await api<{ files?: UploadResponseItem[] }>(
    `/workspaces/${workspaceId}/files/upload`,
    apiKey,
    {
      method: "POST",
      body: JSON.stringify({
        files: [{ name: fileName, contentType, size: buffer.length }],
        allowOverrides: true,
      }),
    },
  );
  const item = presign.files?.[0];
  if (!item?.id || !item.uploadUrl) throw new Error("Browser Use did not return an upload URL for the resume");
  const put = await fetch(item.uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: buffer as unknown as BodyInit,
    signal: AbortSignal.timeout(60_000),
  });
  if (!put.ok) throw new Error(`Resume upload failed (HTTP ${put.status})`);
  return { id: item.id, label: item.path || item.storedName || fileName };
}

function buildTask(input: ApplyInput, otpCode?: string): string {
  const otpLine = otpCode ? `7. The email verification code is: ${otpCode} — enter it when asked.` : "";
  const experience = (input.experience ?? [])
    .slice(0, 4)
    .map((e) => `${e.role} at ${e.company} (${e.startDate || ""} - ${e.endDate || ""})`)
    .join("; ");
  const projects = (input.projects ?? [])
    .slice(0, 5)
    .map((p) => `${p.title} [${(p.tech ?? []).join(", ")}] ${p.link || ""}`.trim())
    .join("; ");
  const education = (input.education ?? [])
    .slice(0, 3)
    .map((e) => `${e.degree || ""} ${e.field || ""}, ${e.school || ""}`.trim())
    .join("; ");
  const certifications = (input.certifications ?? [])
    .slice(0, 5)
    .map((c) => `${c.name || ""} (${c.issuer || ""})`)
    .join("; ");

  return `Apply for this job on behalf of the candidate. The candidate has explicitly consented.

Job: ${input.role} at ${input.company}
Application page: ${input.applyUrl}

Candidate details (use exactly these, invent nothing):
- Name: ${input.userName}
- Email: ${input.userEmail}
- Location: ${input.location || "-"}
- Headline: ${input.headline || "-"}
- Skills: ${(input.skills ?? []).join(", ") || "-"}
- Resume URL: ${input.resumeUrl || "(none — if a resume upload is mandatory and no file is available, STOP and report that)"}
- LinkedIn: ${input.linkedinUrl || "-"}
- GitHub: ${input.githubUrl || "-"}
- Portfolio: ${input.portfolioUrl || "-"}
- Summary: ${input.summary || "-"}
- Experience: ${experience || "-"}
- Projects: ${projects || "-"}
- Education: ${education || "-"}
- Certifications: ${certifications || "-"}

Cover note to paste where a cover letter / "why us" field exists:
${input.coverNote}

Rules:
1. Only apply on this company's own career page / ATS. Never LinkedIn or Indeed.
2. Fill every required field truthfully from the details above. For screening
   questions you cannot answer from these details, choose the most honest
   neutral option or STOP and report the question.
3. Never invent experience, salary expectations beyond a range the candidate
   gave, or work-authorisation answers.
4. Before the final submit click, re-read the form for errors.
5. Submit once. If the site confirms submission, report exactly:
   SUBMISSION_CONFIRMED: <the confirmation text or number visible on the page>
   Otherwise report exactly what blocked submission (CAPTCHA, login wall,
   missing resume, etc.). Never claim success without an on-page confirmation.
6. If the site asks for an email OTP / verification code and no code is
   provided below, STOP immediately and report exactly:
   OTP_REQUIRED: <sender domain shown on the page, or "unknown">
   Do not guess a code.
${otpLine}
`;
}

function parseOtpHint(result: string): string | null {
  const marker = "OTP_REQUIRED:";
  const index = result.indexOf(marker);
  if (index === -1) return null;
  const tail = result.slice(index + marker.length).trim();
  const first = tail.split(/\s+/)[0]?.replace(/[.,;:]+$/, "") || "unknown";
  return first || "unknown";
}

function checkSubmission(result: string): ApplyResult {
  const logs = [`[browser-use:cloud] ${result.slice(0, 2000) || "(empty result)"}`];
  const otpHint = parseOtpHint(result);
  if (otpHint) {
    return {
      ok: false,
      logs: [...logs, "[browser-use:cloud] Site requested an email verification code; not submitted."],
      error: `OTP_REQUIRED:${otpHint} — the site asked for an email verification code. Re-run once OTP handling is available.`,
      otpRequired: true,
      otpSender: otpHint,
      rawResult: result,
    };
  }
  if (!result.includes("SUBMISSION_CONFIRMED:")) {
    return {
      ok: false,
      logs: [...logs, "No on-page submission confirmation was reported; application not marked submitted."],
      error: "No on-page submission confirmation was reported; application not marked submitted.",
      rawResult: result,
    };
  }
  const markerIndex = result.indexOf("SUBMISSION_CONFIRMED:") + "SUBMISSION_CONFIRMED:".length;
  const confirmation = result.slice(markerIndex).trim().split("\n")[0]?.trim();
  return { ok: true, logs, confirmation, rawResult: result };
}

async function toResumeFile(input: ApplyInput): Promise<{ fileName: string; contentType: string; buffer: Buffer } | null> {
  if (input.resumeText.trim()) {
    return { fileName: "resume.pdf", contentType: "application/pdf", buffer: buildResumePdf(input.resumeText) };
  }
  if (input.resumeUrl.trim()) {
    const res = await fetch(input.resumeUrl, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`Couldn't download resume URL (HTTP ${res.status})`);
    const buffer = Buffer.from(await res.arrayBuffer());
    const pathName = new URL(input.resumeUrl).pathname;
    const fileName = decodeURIComponent(pathName.split("/").pop() || "resume.pdf");
    const contentType = res.headers.get("content-type")?.split(";")[0] || "application/pdf";
    return { fileName, contentType, buffer };
  }
  return null;
}

export async function applyWithBrowserUse(input: ApplyInput): Promise<ApplyResult> {
  const apiKey = process.env.BROWSER_USE_API_KEY?.trim();
  if (!apiKey) {
    return {
      ok: false,
      logs: ["BROWSER_USE_API_KEY missing for live-cloud mode. Get one at cloud.browser-use.com."],
      error: "BROWSER_USE_API_KEY missing for live-cloud mode.",
    };
  }
  if (!input.resumeText.trim() && !input.resumeUrl.trim()) {
    return {
      ok: false,
      logs: ["Resume missing. Add a resume in the Resume tab before applying."],
      error: "Resume missing. Add a resume in the Resume tab before applying.",
    };
  }

  const timeoutMs = Number(process.env.BROWSER_USE_TIMEOUT_MS ?? 900_000);
  const maxCostRaw = process.env.BROWSER_USE_MAX_COST_USD;
  const maxCostUsd = maxCostRaw ? Number(maxCostRaw) : undefined;
  let task = buildTask(input);

  try {
    const resumeFile = await toResumeFile(input);
    const workspace = await api<{ id: string }>("/workspaces", apiKey, {
      method: "POST",
      body: JSON.stringify({ name: "job-application" }),
    });

    let attachedFileIds: string[] | undefined;
    let resumeLabel: string | undefined;
    if (resumeFile) {
      const uploaded = await uploadResume(
        apiKey,
        workspace.id,
        resumeFile.fileName,
        resumeFile.contentType,
        resumeFile.buffer,
      );
      if (uploaded) {
        attachedFileIds = [uploaded.id];
        resumeLabel = uploaded.label;
      }
    }
    if (resumeLabel) {
      task += `\nThe candidate's resume is attached to this run (${resumeLabel}). Use it when a file upload is required.`;
    }

    const run = await api<RunCreateResponse>("/runs", apiKey, {
      method: "POST",
      body: JSON.stringify({
        task,
        workspaceId: workspace.id,
        ...(attachedFileIds ? { attachedFileIds } : {}),
        ...(maxCostUsd && Number.isFinite(maxCostUsd) ? { maxCostUsd } : {}),
      }),
    });

    const startedAt = Date.now();
    let seenStatus = false;
    let status = "pending";
    for (;;) {
      let response: Response;
      try {
        response = await fetch(`${BASE_URL}/runs/${run.id}/status`, {
          headers: authHeaders(apiKey),
          signal: AbortSignal.timeout(30_000),
        });
      } catch (error) {
        if (Date.now() - startedAt > timeoutMs) throw error;
        await sleep(3000);
        continue;
      }
      if (response.status === 404 && !seenStatus && Date.now() - startedAt < 5000) {
        await sleep(500);
        continue;
      }
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(`Browser Use run status failed (HTTP ${response.status}): ${text.slice(0, 300)}`);
      }
      const body = (await response.json()) as RunStatusResponse;
      seenStatus = true;
      status = body.status;
      if (TERMINAL_STATUSES.has(status)) break;
      if (Date.now() - startedAt > timeoutMs) {
        throw new Error(`Browser Use run ${run.id} did not complete within ${Math.round(timeoutMs / 1000)}s`);
      }
      await sleep(2000);
    }

    const summary = await api<RunSummary>(`/runs/${run.id}`, apiKey);
    if (summary.status !== "completed") {
      const reason =
        summary.error || summary.errorMessage || `Run ended with status ${summary.status}`;
      return {
        ok: false,
        logs: [`[browser-use:cloud] Run ${run.id} ${summary.status}: ${reason}`],
        error: `Browser Use run ${summary.status}: ${reason}`,
        runId: run.id,
      };
    }
    const checked = checkSubmission(String(summary.result ?? ""));
    return { ...checked, runId: run.id };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      logs: [`[browser-use:cloud] ${message}`],
      error: message,
    };
  }
}
