import "dotenv/config";
import { jobs, requireDb } from "@swipe-jobs/db";

/**
 * Seed jobs. NOTE: applyUrl points at ATS/company career pages (Greenhouse /
 * Lever / Ashby style), not LinkedIn/Indeed — we skip the big job boards and
 * apply where the company actually reads applications. Replace with real
 * ingestion (ATS public job-board APIs) before launch.
 */
const seedJobs = [
  ["seed-01", "Razorpay", "Frontend Engineer", "Bengaluru", true, 18, 32, ["React", "TypeScript", "React Native"], "Build checkout used by millions of Indian businesses.", ["ESOPs", "Remote-first", "Learning budget"], "https://job-boards.greenhouse.io/razorpay", "greenhouse"],
  ["seed-02", "CRED", "React Native Engineer", "Bengaluru", false, 24, 45, ["React Native", "TypeScript", "Reanimated"], "Craft the most polished consumer app in India.", ["Top-of-market pay", "Design-led"], "https://careers.cred.club", "company-site"],
  ["seed-03", "Zerodha", "Backend Engineer (Go)", "Remote (India)", true, 20, 38, ["Go", "Postgres", "Redis"], "Small team, huge scale, no nonsense.", ["Profit sharing", "Remote"], "https://zerodha.com/careers", "company-site"],
  ["seed-04", "Linear", "Product Engineer", "Remote", true, 90, 140, ["TypeScript", "React", "GraphQL"], "Build the tool product teams swear by.", ["Fully remote", "Async culture"], "https://jobs.ashbyhq.com/linear", "ashby"],
  ["seed-05", "Vercel", "Full-stack Engineer", "Remote", true, 85, 130, ["Next.js", "TypeScript", "Postgres"], "Ship the frontend cloud.", ["Remote", "Equity"], "https://vercel.com/careers", "greenhouse"],
  ["seed-06", "Swiggy", "SDE-2, Consumer App", "Bengaluru", false, 22, 40, ["React Native", "TypeScript", "GraphQL"], "Food delivery at 10-minute scale.", ["ESOPs", "Free food credits"], "https://careers.swiggy.com", "company-site"],
  ["seed-07", "Postman", "Software Engineer, API Platform", "Remote (India)", true, 25, 45, ["Node.js", "TypeScript", "Postgres"], "APIs for 30M+ developers.", ["Remote-first", "Equity"], "https://jobs.lever.co/postman", "lever"],
  ["seed-08", "Browserbase", "AI Engineer", "Remote", true, 95, 150, ["TypeScript", "Playwright", "LLMs"], "Browser infrastructure for AI agents. Very on-theme.", ["Remote", "Early equity"], "https://jobs.ashbyhq.com/browserbase", "ashby"],
  ["seed-09", "Groww", "Mobile Engineer", "Bengaluru", false, 20, 36, ["React Native", "TypeScript", "Fintech"], "Investing for crores of Indians.", ["ESOPs", "Health cover"], "https://groww.in/careers", "company-site"],
  ["seed-10", "Supabase", "Developer Advocate Engineer", "Remote", true, 80, 125, ["Postgres", "TypeScript", "Content"], "Open-source Firebase alternative.", ["Fully remote", "OSS time"], "https://jobs.ashbyhq.com/supabase", "ashby"],
  ["seed-11", "Meesho", "SDE-1", "Bengaluru", true, 14, 24, ["Java", "React", "SQL"], "E-commerce for Bharat.", ["Remote-friendly", "ESOPs"], "https://www.meesho.io/jobs", "company-site"],
  ["seed-12", "Anthropic", "Software Engineer, Product", "Remote (US)", true, 150, 220, ["TypeScript", "React", "Python"], "Build Claude products people love.", ["Mission-driven", "Top comp"], "https://job-boards.greenhouse.io/anthropic", "greenhouse"],
  ["seed-13", "PhonePe", "Frontend Engineer", "Pune", false, 18, 34, ["React", "TypeScript", "Performance"], "UPI scale: billions of transactions.", ["ESOPs", "Hybrid"], "https://www.phonepe.com/careers", "company-site"],
  ["seed-14", "Dub", "Full-stack Engineer", "Remote", true, 70, 110, ["Next.js", "TypeScript", "Prisma"], "Open-source link management, tiny team.", ["Remote", "OSS"], "https://jobs.ashbyhq.com/dub", "ashby"],
  ["seed-15", "Freshworks", "Senior Frontend Engineer", "Chennai", true, 20, 35, ["React", "TypeScript", "Design systems"], "SaaS used worldwide, built in India.", ["Hybrid", "RSUs"], "https://www.freshworks.com/company/careers", "company-site"],
  ["seed-16", "Perplexity", "Mobile Engineer", "Remote", true, 110, 170, ["React Native", "TypeScript", "AI"], "Answer engine, answer-fast app.", ["Remote", "Equity"], "https://jobs.ashbyhq.com/perplexity", "ashby"],
  ["seed-17", "Zeta", "Backend Engineer", "Mumbai", true, 22, 42, ["Java", "Postgres", "Kafka"], "Banking tech for global banks.", ["Remote-friendly", "ESOPs"], "https://www.zeta.tech/careers", "company-site"],
  ["seed-18", "Cal.com", "Product Engineer", "Remote", true, 75, 120, ["Next.js", "TypeScript", "tRPC"], "Scheduling infrastructure, open source.", ["Fully remote", "Async"], "https://jobs.ashbyhq.com/cal", "ashby"],
] as const;

async function main() {
  const db = requireDb();
  for (const [id, company, role, location, remote, min, max, skills, pitch, perks, applyUrl, source] of seedJobs) {
    await db
      .insert(jobs)
      .values({
        id, company, role, location, remote,
        salaryMinLpa: min, salaryMaxLpa: max,
        skills: [...skills], pitch, perks: [...perks], applyUrl, source,
        active: false, // static seed roles are demo placeholders, never live openings
      })
      .onConflictDoNothing({ target: jobs.id });
  }
  console.log(`Seeded ${seedJobs.length} jobs.`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
