import type { Job } from "@swipe-jobs/shared";

/** Offline/demo deck shown when the API isn't reachable yet (env not added). */
export const sampleJobs: Job[] = [
  { id: "demo-1", company: "Razorpay", role: "Frontend Engineer", location: "Bengaluru", remote: true, salaryMinLpa: 18, salaryMaxLpa: 32, skills: ["React", "TypeScript", "React Native"], pitch: "Build checkout used by millions of Indian businesses.", perks: ["ESOPs", "Remote-first"], applyUrl: "https://job-boards.greenhouse.io/razorpay", source: "greenhouse", matchScore: 92 },
  { id: "demo-2", company: "Browserbase", role: "AI Engineer", location: "Remote", remote: true, salaryMinLpa: 95, salaryMaxLpa: 150, skills: ["TypeScript", "Playwright", "LLMs"], pitch: "Browser infrastructure for AI agents. Very on-theme.", perks: ["Remote", "Early equity"], applyUrl: "https://jobs.ashbyhq.com/browserbase", source: "ashby", matchScore: 88 },
  { id: "demo-3", company: "CRED", role: "React Native Engineer", location: "Bengaluru", remote: false, salaryMinLpa: 24, salaryMaxLpa: 45, skills: ["React Native", "TypeScript", "Reanimated"], pitch: "Craft the most polished consumer app in India.", perks: ["Top-of-market pay"], applyUrl: "https://careers.cred.club", source: "company-site", matchScore: 85 },
  { id: "demo-4", company: "Linear", role: "Product Engineer", location: "Remote", remote: true, salaryMinLpa: 90, salaryMaxLpa: 140, skills: ["TypeScript", "React", "GraphQL"], pitch: "Build the tool product teams swear by.", perks: ["Fully remote", "Async"], applyUrl: "https://jobs.ashbyhq.com/linear", source: "ashby", matchScore: 81 },
];
