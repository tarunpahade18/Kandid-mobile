/**
 * Dependency-free resume PDF builder. Renders plain resume text into a
 * standard single/multi-page PDF (Helvetica 10pt, Letter) that ATS upload
 * fields accept. No native libs, works in Node and tsx.
 */

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const MARGIN_X = 50;
const MARGIN_TOP = 50;
const FONT_SIZE = 10;
const LEADING = 14;
const COLS = 102;
const LINES_PER_PAGE = Math.floor((PAGE_HEIGHT - MARGIN_TOP * 2) / LEADING);
const MAX_PAGES = 20;

function toLatin1(value: string): string {
  return value
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2013\u2014\u2015]/g, "-")
    .replace(/\u2022|\u2023|\u2043/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\u00A0/g, " ")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x09\x0A\x0D\x20-\xFF]/g, "?");
}

function wrapLine(line: string, max: number): string[] {
  const trimmed = line.replace(/\s+/g, " ").trim();
  if (!trimmed) return [""];
  const words = trimmed.split(" ");
  const out: string[] = [];
  let current = "";
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= max) {
      current += ` ${word}`;
    } else {
      out.push(current);
      current = word;
    }
  }
  if (current) out.push(current);
  const clamped: string[] = [];
  for (const seg of out) {
    if (seg.length <= max) {
      clamped.push(seg);
    } else {
      for (let i = 0; i < seg.length; i += max) clamped.push(seg.slice(i, i + max));
    }
  }
  return clamped;
}

function pdfEscape(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

export function buildResumePdf(resumeText: string): Buffer {
  const text = toLatin1(resumeText.replace(/\r\n?/g, "\n"));
  const lines: string[] = [];
  for (const raw of text.split("\n")) {
    const clean = raw.replace(/\t/g, "  ").replace(/^#+\s*/, "");
    for (const segment of wrapLine(clean, COLS)) lines.push(segment);
  }
  if (!lines.length) lines.push("");

  const pages: string[][] = [];
  for (let i = 0; i < lines.length && pages.length < MAX_PAGES; i += LINES_PER_PAGE) {
    pages.push(lines.slice(i, i + LINES_PER_PAGE));
  }
  if (!pages.length) pages.push([""]);

  const pageStartY = PAGE_HEIGHT - MARGIN_TOP - FONT_SIZE;
  const objects: string[] = [];
  const pageObjectNums: number[] = [];

  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  objects[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>";

  let nextObj = 5;
  for (const pageLines of pages) {
    const pageObj = nextObj++;
    const contentObj = nextObj++;
    pageObjectNums.push(pageObj);
    const body = pageLines
      .map((line, index) => `${index === 0 ? "" : "T*\n"}(${pdfEscape(line)}) Tj`)
      .join("\n");
    const content = `BT\n/F1 ${FONT_SIZE} Tf\n${LEADING} TL\n${MARGIN_X} ${pageStartY} Td\n${body}\nET`;
    objects[pageObj] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] ` +
      `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObj} 0 R >>`;
    objects[contentObj] = `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`;
  }
  objects[2] =
    `<< /Type /Pages /Kids [${pageObjectNums.map((n) => `${n} 0 R`).join(" ")}] /Count ${pageObjectNums.length} >>`;

  const chunks: string[] = ["%PDF-1.4\n", "%\xE2\xE3\xCF\xD3\n"];
  let offset = Buffer.byteLength(chunks[0] + chunks[1], "latin1");
  const offsets: number[] = [];
  for (let i = 1; i < nextObj; i++) {
    const obj = objects[i];
    if (obj === undefined) throw new Error(`Missing PDF object ${i}`);
    offsets[i] = offset;
    const serialized = `${i} 0 obj\n${obj}\nendobj\n`;
    chunks.push(serialized);
    offset += Buffer.byteLength(serialized, "latin1");
  }
  const xrefOffset = offset;
  let xref = `xref\n0 ${nextObj}\n0000000000 65535 f \n`;
  for (let i = 1; i < nextObj; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  const trailer =
    `trailer\n<< /Size ${nextObj} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(chunks.join("") + xref + trailer, "latin1");
}
