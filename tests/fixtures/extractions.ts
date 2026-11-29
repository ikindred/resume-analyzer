/** Realistic `resumes.extracted` bodies (no contactInfo), shaped like `toStoredBody` output. */

export const seniorDev = {
  candidateName: "Jane Doe",
  summary:
    "Full-stack engineer with 8 years building React and Node.js products for logistics and fintech teams.",
  skills: ["React", "TypeScript", "Node.js", "PostgreSQL", "AWS"],
  skillsSections: [
    { title: "Frontend", items: ["React", "Next.js", "TypeScript", "Tailwind CSS"] },
    { title: "Backend", items: ["Node.js", "PostgreSQL", "Redis"] },
    { title: "Cloud", items: ["AWS", "Docker", "Terraform"] },
  ],
  standaloneProjects: [
    {
      title: "Open-source CSV validator",
      duration: "2022",
      companyOrContext: "Personal",
      bullets: ["Published an npm package with 2k weekly downloads", "Wrote a streaming parser handling 1GB files"],
    },
  ],
  experience: [
    {
      title: "Senior Software Engineer",
      company: "Acme Logistics",
      duration: "Mar 2023 - Present",
      location: "Makati, PH",
      jobResponsibilities: [
        "Led a team of 5 building the dispatch dashboard in React",
        "Cut API p95 latency from 900ms to 220ms",
        "Mentored 3 junior engineers",
      ],
      jobResponsibilityBlocks: [
        {
          subtitle: "Dispatch platform",
          items: ["Led a team of 5 building the dispatch dashboard in React", "Cut API p95 latency from 900ms to 220ms"],
        },
        { subtitle: "Team", items: ["Mentored 3 junior engineers"] },
      ],
      specialistLead: "Tech lead for the web platform squad",
      projectsInclude: ["Realtime driver tracking", "Billing export service"],
    },
    {
      title: "Software Engineer",
      company: "PayFlow",
      duration: "Jan 2020 - Feb 2023",
      location: "Remote",
      jobResponsibilities: [
        "Built payment reconciliation services in Node.js and PostgreSQL",
        "Introduced contract tests that removed a class of release regressions",
      ],
      projectsInclude: [],
    },
    {
      title: "Junior Developer",
      company: "Web Studio",
      duration: "2017-2019",
      jobResponsibilities: ["Delivered 12 client websites in WordPress and React"],
      projectsInclude: [],
    },
  ],
  education: [{ degree: "BS Computer Science", school: "University of the Philippines", year: "2016" }],
  certificates: [
    { name: "AWS Certified Developer - Associate", datedItems: [{ period: "2022", items: ["DVA-C02"] }] },
    { name: "Scrum Master (PSM I)" },
  ],
  trainings: ["Advanced PostgreSQL performance workshop", "Secure coding bootcamp"],
};

export const freshGrad = {
  candidateName: "Mark Reyes",
  summary: "",
  skills: ["Python", "SQL", "Excel", "Communication"],
  skillsSections: [],
  standaloneProjects: [],
  experience: [
    {
      title: "Data Analyst Intern",
      company: "Metro Bank",
      duration: "Jun 2025 - Aug 2025",
      jobResponsibilities: [
        "Built weekly churn dashboards in Excel and SQL",
        "Cleaned 40k customer records with Python scripts",
      ],
      projectsInclude: [],
    },
  ],
  education: [
    { degree: "BS Statistics", school: "De La Salle University", year: "2025" },
    { degree: "Senior High School, STEM", school: "Manila Science High School", year: "2021" },
  ],
  certificates: [],
  trainings: ["Google Data Analytics (Coursera)", "SQL for Data Science", "Excel Power Query"],
};

/** Scanned PDF where extraction found almost nothing. */
export const sparse = {
  candidateName: "R. Santos",
  summary: "",
  skills: ["Welding"],
  skillsSections: [],
  experience: [],
  education: [],
  certificates: [],
  trainings: [],
};

export const sparseRawText = [
  "ROBERTO SANTOS\nSkilled welder, 12 years of shipyard experience",
  "WORK HISTORY\nHull welder, Subic Shipyard, 2012-2024\nCertified SMAW and GTAW",
  "TRAINING\nTESDA Welding NC II",
].join("\n\n");

/** One role with 300 bullets: far over the ~1,200 token chunk limit. */
export const oversizedRole = {
  candidateName: "Long Resume",
  summary: "Consultant.",
  skills: ["SQL"],
  skillsSections: [],
  experience: [
    {
      title: "Consultant",
      company: "BigCo",
      duration: "Jan 2010 - Dec 2019",
      jobResponsibilities: Array.from(
        { length: 300 },
        (_, i) => `Item ${i + 1}: delivered a client engagement with measurable results across the region`,
      ),
      projectsInclude: [],
    },
  ],
  education: [{ degree: "BA Economics", school: "Ateneo de Manila", year: "2009" }],
  certificates: [],
  trainings: [],
};
