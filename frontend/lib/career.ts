/**
 * Career Guidance: profile options, self-assessment, career domains, roadmaps
 * and the transparent matching logic.
 *
 * Matching uses ONLY what the student enters (profile + self-assessment).
 * EEG data is never read here: focus scores and band ratios are not valid
 * indicators of aptitude, intelligence or career suitability.
 *
 * No path aliases in this file so it can be unit-tested with plain Node.
 */

// ---------------------------------------------------------------------------
// Profile options
// ---------------------------------------------------------------------------

export type ProfileField =
  | "interests"
  | "subjects"
  | "strengths"
  | "skills"
  | "activities"
  | "preferences";

export interface Option {
  id: string;
  label: string;
}

export const PROFILE_FIELDS: {
  field: ProfileField;
  title: string;
  hint: string;
  weight: number;
  options: Option[];
}[] = [
  {
    field: "interests",
    title: "Areas of interest",
    hint: "Topics you enjoy learning about, in or out of school.",
    weight: 3,
    options: [
      { id: "coding", label: "Coding & apps" },
      { id: "data", label: "Numbers & data" },
      { id: "ai", label: "AI & robotics" },
      { id: "electronics", label: "Electronics & gadgets" },
      { id: "health", label: "Health & the human body" },
      { id: "science", label: "How nature & science work" },
      { id: "art", label: "Art, design & media" },
      { id: "business", label: "Business & money" },
      { id: "people", label: "Helping people & society" },
    ],
  },
  {
    field: "subjects",
    title: "Preferred subjects",
    hint: "Subjects you like most, not just the ones you score best in.",
    weight: 2,
    options: [
      { id: "maths", label: "Mathematics" },
      { id: "physics", label: "Physics" },
      { id: "chemistry", label: "Chemistry" },
      { id: "biology", label: "Biology" },
      { id: "cs", label: "Computer Science" },
      { id: "electronics_subj", label: "Electronics" },
      { id: "commerce", label: "Economics / Commerce" },
      { id: "arts_subj", label: "Art / Design" },
      { id: "languages", label: "English & languages" },
    ],
  },
  {
    field: "strengths",
    title: "Strengths (self-reported)",
    hint: "What friends or teachers say you are good at.",
    weight: 1,
    options: [
      { id: "logic", label: "Logical reasoning" },
      { id: "imagination", label: "Imagination" },
      { id: "detail", label: "Attention to detail" },
      { id: "explaining", label: "Explaining things" },
      { id: "teamwork", label: "Teamwork" },
      { id: "leadership", label: "Leadership" },
      { id: "curiosity", label: "Curiosity" },
      { id: "empathy", label: "Empathy" },
    ],
  },
  {
    field: "skills",
    title: "Skills you already have",
    hint: "Anything you have actually tried, even at a beginner level.",
    weight: 1,
    options: [
      { id: "programming", label: "Programming" },
      { id: "spreadsheets", label: "Spreadsheets" },
      { id: "circuits", label: "Circuits / Arduino" },
      { id: "drawing", label: "Drawing / design tools" },
      { id: "writing", label: "Writing" },
      { id: "speaking", label: "Public speaking" },
      { id: "lab", label: "Lab experiments" },
      { id: "organizing", label: "Organizing events" },
    ],
  },
  {
    field: "activities",
    title: "Preferred activities",
    hint: "How you like to spend free time or club time.",
    weight: 2,
    options: [
      { id: "building", label: "Building & making things" },
      { id: "puzzles", label: "Solving puzzles" },
      { id: "designing", label: "Drawing & designing" },
      { id: "investigating", label: "Reading & investigating" },
      { id: "leading", label: "Leading teams" },
      { id: "presenting", label: "Presenting & debating" },
      { id: "tinkering", label: "Tinkering with hardware" },
      { id: "analyzing", label: "Analyzing information" },
      { id: "caring", label: "Helping & caring for others" },
    ],
  },
  {
    field: "preferences",
    title: "Academic preferences",
    hint: "How you like to learn.",
    weight: 1,
    options: [
      { id: "hands_on", label: "Hands-on labs" },
      { id: "theory", label: "Theory & proofs" },
      { id: "group", label: "Group projects" },
      { id: "independent", label: "Independent study" },
      { id: "real_world", label: "Real-world case studies" },
    ],
  },
];

export interface CareerProfile {
  interests: string[];
  subjects: string[];
  strengths: string[];
  skills: string[];
  activities: string[];
  preferences: string[];
  aspirations: string;
}

export const EMPTY_PROFILE: CareerProfile = {
  interests: [],
  subjects: [],
  strengths: [],
  skills: [],
  activities: [],
  preferences: [],
  aspirations: "",
};

// ---------------------------------------------------------------------------
// Self-assessment (Likert 1–5, transparent mean-based scoring)
// ---------------------------------------------------------------------------

export type Dimension =
  | "analytical"
  | "problem_solving"
  | "creativity"
  | "communication"
  | "technical"
  | "research"
  | "practical";

export const LIKERT = [
  "Not like me",
  "A little like me",
  "Somewhat like me",
  "Mostly like me",
  "Very much like me",
];

export const ASSESSMENT: {
  dimension: Dimension;
  title: string;
  questions: { id: string; text: string }[];
}[] = [
  {
    dimension: "analytical",
    title: "Analytical thinking",
    questions: [
      { id: "an1", text: "I like breaking a big problem into smaller parts before solving it." },
      { id: "an2", text: "When I see numbers or a chart, I look for patterns." },
      { id: "an3", text: "I check whether an answer actually makes sense before accepting it." },
    ],
  },
  {
    dimension: "problem_solving",
    title: "Problem-solving",
    questions: [
      { id: "ps1", text: "When I get stuck, I try a different approach rather than giving up." },
      { id: "ps2", text: "I enjoy puzzles or challenges that take several steps." },
      { id: "ps3", text: "I can usually figure out why something stopped working." },
    ],
  },
  {
    dimension: "creativity",
    title: "Creativity",
    questions: [
      { id: "cr1", text: "I often come up with ideas that are different from my classmates'." },
      { id: "cr2", text: "I enjoy designing, drawing, writing stories or making things look good." },
      { id: "cr3", text: "I like trying new ways of doing ordinary tasks." },
    ],
  },
  {
    dimension: "communication",
    title: "Communication",
    questions: [
      { id: "co1", text: "I can explain a difficult idea so a friend understands it." },
      { id: "co2", text: "I am comfortable presenting in front of a class." },
      { id: "co3", text: "I enjoy discussions and listening to other people's views." },
    ],
  },
  {
    dimension: "technical",
    title: "Technical aptitude",
    questions: [
      { id: "te1", text: "I enjoy learning new software, apps or tools." },
      { id: "te2", text: "I am curious about how machines, circuits or computers work inside." },
      { id: "te3", text: "I have built, coded or repaired something on my own." },
    ],
  },
  {
    dimension: "research",
    title: "Research orientation",
    questions: [
      { id: "re1", text: "I ask 'why' and look up answers beyond the textbook." },
      { id: "re2", text: "I would enjoy running an experiment and recording careful observations." },
      { id: "re3", text: "I stay patient with tasks that take a long time to show results." },
    ],
  },
  {
    dimension: "practical",
    title: "Practical learning",
    questions: [
      { id: "pr1", text: "I learn best by doing something with my hands." },
      { id: "pr2", text: "I prefer projects with a real, visible result over pure theory." },
      { id: "pr3", text: "I like learning through labs, internships or field visits." },
    ],
  },
];

/** answers: question id → 1..5 */
export type Answers = Record<string, number>;

export interface DimensionScore {
  dimension: Dimension;
  title: string;
  answered: number;
  total: number;
  /** 0–100, null until at least one question is answered */
  score: number | null;
}

/** score = (mean answer − 1) / 4 × 100, over answered questions only. */
export function scoreAssessment(answers: Answers): DimensionScore[] {
  return ASSESSMENT.map(({ dimension, title, questions }) => {
    const vals = questions
      .map((q) => answers[q.id])
      .filter((v): v is number => typeof v === "number" && v >= 1 && v <= 5);
    const mean = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
    return {
      dimension,
      title,
      answered: vals.length,
      total: questions.length,
      score: mean === null ? null : Math.round(((mean - 1) / 4) * 100),
    };
  });
}

// ---------------------------------------------------------------------------
// Career domains
// ---------------------------------------------------------------------------

export interface RoadmapItem {
  id: string;
  kind: "skill" | "course" | "project" | "activity";
  text: string;
}

export interface RoadmapStage {
  title: string;
  items: RoadmapItem[];
}

export interface CareerDomain {
  id: string;
  name: string;
  summary: string;
  tags: Partial<Record<ProfileField, string[]>>;
  dimensions: Dimension[];
  skills: string[];
  qualifications: string[];
  resources: string[];
  projects: string[];
  pathways: string[];
  roadmap: RoadmapStage[];
}

export const CAREER_DOMAINS: CareerDomain[] = [
  {
    id: "software",
    name: "Software Engineering",
    summary: "Designing, building and maintaining the apps, websites and systems people use every day.",
    tags: {
      interests: ["coding"],
      subjects: ["cs", "maths"],
      strengths: ["logic", "detail", "teamwork"],
      skills: ["programming"],
      activities: ["building", "puzzles"],
      preferences: ["hands_on", "group", "independent"],
    },
    dimensions: ["problem_solving", "technical", "analytical"],
    skills: ["Programming (Python, JavaScript, Java or C++)", "Data structures & algorithms", "Version control with Git", "Debugging and testing", "Working in a team on shared code"],
    qualifications: ["B.E./B.Tech in Computer or IT (via JEE / state CETs)", "BCA → MCA, or B.Sc Computer Science", "A portfolio of real projects matters as much as the degree"],
    resources: ["CS50x – Harvard's free intro to computer science (edX)", "The Odin Project or freeCodeCamp – free web development tracks", "NPTEL programming & data-structures courses (nptel.ac.in)"],
    projects: ["A school timetable or attendance web app", "A command-line quiz game", "A small website for a local shop or club"],
    pathways: ["Software developer", "Web / mobile developer", "Backend or cloud engineer", "QA / test engineer"],
    roadmap: [
      { title: "Foundation", items: [
        { id: "sw-f1", kind: "skill", text: "Learn the basics of one language (Python recommended)" },
        { id: "sw-f2", kind: "course", text: "Complete the first 5 weeks of CS50x" },
        { id: "sw-f3", kind: "activity", text: "Solve 20 beginner problems on a coding practice site" },
      ] },
      { title: "Build", items: [
        { id: "sw-b1", kind: "skill", text: "Learn Git and publish code on GitHub" },
        { id: "sw-b2", kind: "project", text: "Build and share a small web app" },
        { id: "sw-b3", kind: "course", text: "Finish one freeCodeCamp or Odin Project module" },
      ] },
      { title: "Apply", items: [
        { id: "sw-a1", kind: "activity", text: "Take part in a hackathon or coding club" },
        { id: "sw-a2", kind: "project", text: "Build something useful for your school or community" },
      ] },
      { title: "Advance", items: [
        { id: "sw-v1", kind: "skill", text: "Study data structures & algorithms" },
        { id: "sw-v2", kind: "activity", text: "Contribute to an open-source project" },
      ] },
    ],
  },
  {
    id: "data_science",
    name: "Data Science",
    summary: "Finding useful answers in data, from sports statistics to public health trends.",
    tags: {
      interests: ["data", "coding"],
      subjects: ["maths", "cs", "commerce"],
      strengths: ["logic", "detail", "curiosity"],
      skills: ["spreadsheets", "programming"],
      activities: ["analyzing", "puzzles", "investigating"],
      preferences: ["real_world", "independent"],
    },
    dimensions: ["analytical", "research", "technical"],
    skills: ["Statistics & probability", "Python with pandas", "Data cleaning and visualization", "Asking good questions of data", "Communicating findings with charts"],
    qualifications: ["B.Sc Statistics / Mathematics / CS, or B.Tech", "M.Sc / M.Tech in Data Science (optional, common)", "Kaggle notebooks and project portfolio"],
    resources: ["Kaggle Learn – free Python, Pandas and Intro to ML micro-courses", "Khan Academy – Statistics & Probability", "NPTEL – Data Science for Engineers"],
    projects: ["Analyze your class's (anonymised) survey results", "Visualize local rainfall or air-quality data", "Track and chart your study hours for a month"],
    pathways: ["Data analyst", "Data scientist", "Business intelligence analyst", "Statistician"],
    roadmap: [
      { title: "Foundation", items: [
        { id: "ds-f1", kind: "course", text: "Khan Academy Statistics: first three units" },
        { id: "ds-f2", kind: "skill", text: "Learn spreadsheet formulas and charts" },
      ] },
      { title: "Build", items: [
        { id: "ds-b1", kind: "course", text: "Kaggle Learn: Python and Pandas" },
        { id: "ds-b2", kind: "project", text: "Clean and chart one public dataset" },
      ] },
      { title: "Apply", items: [
        { id: "ds-a1", kind: "project", text: "Answer a real question with data and present it" },
        { id: "ds-a2", kind: "activity", text: "Enter a beginner Kaggle competition" },
      ] },
      { title: "Advance", items: [
        { id: "ds-v1", kind: "course", text: "Kaggle Learn: Intro to Machine Learning" },
        { id: "ds-v2", kind: "skill", text: "Learn SQL basics" },
      ] },
    ],
  },
  {
    id: "ai",
    name: "Artificial Intelligence",
    summary: "Building systems that learn from data, such as speech recognition, recommendation and vision.",
    tags: {
      interests: ["ai", "coding", "data"],
      subjects: ["maths", "cs"],
      strengths: ["logic", "curiosity"],
      skills: ["programming"],
      activities: ["puzzles", "analyzing", "building"],
      preferences: ["theory", "independent"],
    },
    dimensions: ["analytical", "technical", "research"],
    skills: ["Python programming", "Linear algebra, calculus & probability", "Machine learning fundamentals", "Evaluating models fairly", "Understanding AI ethics and bias"],
    qualifications: ["B.Tech in CS / AI & Data Science, or B.Sc Maths/CS", "M.Tech / MS / PhD for research roles", "Strong maths is the main prerequisite"],
    resources: ["Elements of AI – free, non-technical intro (University of Helsinki)", "Machine Learning Specialization – Andrew Ng (Coursera; financial aid available)", "fast.ai – Practical Deep Learning for Coders (free)"],
    projects: ["Train an image classifier for plant leaves", "Build a simple chatbot that answers school FAQs", "Explore bias in a public dataset"],
    pathways: ["Machine learning engineer", "AI researcher", "Computer vision / NLP engineer", "AI product specialist"],
    roadmap: [
      { title: "Foundation", items: [
        { id: "ai-f1", kind: "course", text: "Complete Elements of AI" },
        { id: "ai-f2", kind: "skill", text: "Learn Python basics" },
        { id: "ai-f3", kind: "skill", text: "Revise matrices, functions and probability" },
      ] },
      { title: "Build", items: [
        { id: "ai-b1", kind: "course", text: "Start the Machine Learning Specialization" },
        { id: "ai-b2", kind: "project", text: "Train your first classifier on a small dataset" },
      ] },
      { title: "Apply", items: [
        { id: "ai-a1", kind: "project", text: "Build an AI project that solves a local problem" },
        { id: "ai-a2", kind: "activity", text: "Write a short note on the ethical risks of your project" },
      ] },
      { title: "Advance", items: [
        { id: "ai-v1", kind: "course", text: "fast.ai Practical Deep Learning, part 1" },
        { id: "ai-v2", kind: "activity", text: "Read and summarise one AI research paper" },
      ] },
    ],
  },
  {
    id: "embedded",
    name: "Electronics & Embedded Systems",
    summary: "Designing circuits and the small computers inside phones, cars, wearables and devices like NeuroBand.",
    tags: {
      interests: ["electronics", "ai"],
      subjects: ["physics", "electronics_subj", "maths"],
      strengths: ["detail", "logic", "curiosity"],
      skills: ["circuits", "programming"],
      activities: ["tinkering", "building"],
      preferences: ["hands_on"],
    },
    dimensions: ["technical", "practical", "problem_solving"],
    skills: ["Circuit basics (Ohm's law, sensors)", "Microcontroller programming (Arduino / ESP32, C/C++)", "Reading datasheets", "Soldering and safe lab practice", "Debugging hardware with a multimeter"],
    qualifications: ["B.E./B.Tech in Electronics & Telecommunication or Electrical", "Diploma in Electronics → lateral entry to B.Tech", "M.Tech in VLSI / Embedded Systems (often via GATE)"],
    resources: ["Arduino official tutorials (docs.arduino.cc)", "MIT OpenCourseWare 6.002 – Circuits and Electronics", "Espressif ESP32 getting-started guides"],
    projects: ["Room temperature & humidity monitor", "Automatic plant-watering system", "Bluetooth-controlled robot car"],
    pathways: ["Embedded software engineer", "Hardware design engineer", "IoT developer", "VLSI / chip design engineer"],
    roadmap: [
      { title: "Foundation", items: [
        { id: "em-f1", kind: "skill", text: "Learn Ohm's law and basic components" },
        { id: "em-f2", kind: "project", text: "Blink an LED and read a sensor with Arduino" },
      ] },
      { title: "Build", items: [
        { id: "em-b1", kind: "course", text: "Work through the Arduino built-in examples" },
        { id: "em-b2", kind: "project", text: "Build a sensor project that logs data" },
      ] },
      { title: "Apply", items: [
        { id: "em-a1", kind: "project", text: "Connect a device to Wi-Fi with an ESP32" },
        { id: "em-a2", kind: "activity", text: "Join a robotics club or competition" },
      ] },
      { title: "Advance", items: [
        { id: "em-v1", kind: "course", text: "MIT OCW 6.002 lectures 1–6" },
        { id: "em-v2", kind: "skill", text: "Design a simple PCB" },
      ] },
    ],
  },
  {
    id: "biomedical",
    name: "Healthcare & Biomedical Engineering",
    summary: "Applying science and engineering to medicine: medical devices, diagnostics and patient care.",
    tags: {
      interests: ["health", "electronics", "people"],
      subjects: ["biology", "chemistry", "physics"],
      strengths: ["empathy", "detail", "curiosity"],
      skills: ["lab"],
      activities: ["caring", "investigating", "building"],
      preferences: ["hands_on", "real_world"],
    },
    dimensions: ["research", "technical", "practical"],
    skills: ["Human biology & physiology", "Lab and measurement skills", "Signal and image basics", "Ethics and patient safety", "Teamwork with clinicians"],
    qualifications: ["B.E./B.Tech in Biomedical Engineering", "MBBS / BDS / Nursing / Physiotherapy (via NEET)", "B.Sc Biotechnology → M.Sc / M.Tech"],
    resources: ["Khan Academy – Health & Medicine", "NPTEL biomedical engineering courses (search 'biomedical' on nptel.ac.in)", "Visit a hospital's biomedical department on a school trip"],
    projects: ["Pulse-rate monitor with a sensor and Arduino", "Survey on health habits in your school (with consent)", "Model of how a stethoscope or ECG works"],
    pathways: ["Biomedical engineer", "Doctor / allied health professional", "Medical device designer", "Clinical researcher"],
    roadmap: [
      { title: "Foundation", items: [
        { id: "bm-f1", kind: "course", text: "Khan Academy: circulatory and nervous systems" },
        { id: "bm-f2", kind: "skill", text: "Learn basic lab safety and measurement" },
      ] },
      { title: "Build", items: [
        { id: "bm-b1", kind: "project", text: "Build a pulse-rate monitor" },
        { id: "bm-b2", kind: "activity", text: "Interview a doctor or biomedical engineer" },
      ] },
      { title: "Apply", items: [
        { id: "bm-a1", kind: "activity", text: "Volunteer at a health camp or clinic" },
        { id: "bm-a2", kind: "project", text: "Present a health-tech idea at a science fair" },
      ] },
      { title: "Advance", items: [
        { id: "bm-v1", kind: "course", text: "Take one NPTEL biomedical course" },
        { id: "bm-v2", kind: "skill", text: "Learn the basics of research ethics and consent" },
      ] },
    ],
  },
  {
    id: "research",
    name: "Research & Academia",
    summary: "Asking new questions and finding answers through experiments, data and careful reasoning.",
    tags: {
      interests: ["science", "health", "data"],
      subjects: ["physics", "chemistry", "biology", "maths"],
      strengths: ["curiosity", "detail", "explaining"],
      skills: ["lab", "writing"],
      activities: ["investigating", "analyzing", "presenting"],
      preferences: ["theory", "independent"],
    },
    dimensions: ["research", "analytical", "communication"],
    skills: ["Forming testable questions", "Experiment design and record keeping", "Reading research papers", "Scientific writing", "Presenting results honestly"],
    qualifications: ["B.Sc / BS-MS (e.g. IISERs via IAT, NISER via NEST)", "M.Sc, then PhD", "CSIR-NET / GATE for research fellowships"],
    resources: ["MIT OpenCourseWare in your favourite subject", "IASc-INSA-NASI Summer Research Fellowship (for undergraduates)", "Avishkar and other science-fair research competitions"],
    projects: ["A small controlled experiment with a written report", "Replicate a classic experiment and compare results", "A literature review on a question you care about"],
    pathways: ["Research scientist", "Professor / lecturer", "R&D in industry", "Science communicator"],
    roadmap: [
      { title: "Foundation", items: [
        { id: "rs-f1", kind: "skill", text: "Keep a lab notebook for every experiment" },
        { id: "rs-f2", kind: "activity", text: "Read one popular-science article each week" },
      ] },
      { title: "Build", items: [
        { id: "rs-b1", kind: "project", text: "Design and run a small experiment" },
        { id: "rs-b2", kind: "skill", text: "Learn to find and read a research paper" },
      ] },
      { title: "Apply", items: [
        { id: "rs-a1", kind: "activity", text: "Present a project at Avishkar or a science fair" },
        { id: "rs-a2", kind: "activity", text: "Ask a professor about a short project or visit" },
      ] },
      { title: "Advance", items: [
        { id: "rs-v1", kind: "activity", text: "Apply for a summer research fellowship" },
        { id: "rs-v2", kind: "skill", text: "Write a full research report with references" },
      ] },
    ],
  },
  {
    id: "design",
    name: "Design & Creative Technology",
    summary: "Shaping how products, apps, games and media look, feel and work for people.",
    tags: {
      interests: ["art", "coding", "people"],
      subjects: ["arts_subj", "cs", "languages"],
      strengths: ["imagination", "empathy", "detail"],
      skills: ["drawing", "writing"],
      activities: ["designing", "building", "presenting"],
      preferences: ["hands_on", "group", "real_world"],
    },
    dimensions: ["creativity", "communication", "practical"],
    skills: ["Sketching and visual design", "User research and empathy", "Prototyping (e.g. Figma)", "Typography and colour", "Giving and receiving feedback"],
    qualifications: ["B.Des (via UCEED, NID DAT, NIFT)", "BFA or B.Sc Multimedia / Animation", "A strong portfolio is essential"],
    resources: ["Google UX Design Certificate (Coursera; financial aid available)", "Figma's free learning resources", "CS50's Introduction to Game Development (free)"],
    projects: ["Redesign your school website's home page", "Design a poster series for a social cause", "Prototype an app screen and test it with friends"],
    pathways: ["UX / UI designer", "Product designer", "Game or animation artist", "Creative technologist"],
    roadmap: [
      { title: "Foundation", items: [
        { id: "dz-f1", kind: "activity", text: "Sketch one idea every day for two weeks" },
        { id: "dz-f2", kind: "skill", text: "Learn basic Figma" },
      ] },
      { title: "Build", items: [
        { id: "dz-b1", kind: "project", text: "Redesign an app screen you use daily" },
        { id: "dz-b2", kind: "activity", text: "Test your design with three people" },
      ] },
      { title: "Apply", items: [
        { id: "dz-a1", kind: "project", text: "Design for a real club, event or small business" },
        { id: "dz-a2", kind: "course", text: "Start the Google UX Design Certificate" },
      ] },
      { title: "Advance", items: [
        { id: "dz-v1", kind: "skill", text: "Build an online portfolio of 3 case studies" },
        { id: "dz-v2", kind: "activity", text: "Prepare for UCEED / NID / NIFT entrance" },
      ] },
    ],
  },
  {
    id: "business",
    name: "Business & Entrepreneurship",
    summary: "Turning ideas into organisations: planning, leading teams, managing money and serving customers.",
    tags: {
      interests: ["business", "people"],
      subjects: ["commerce", "maths", "languages"],
      strengths: ["leadership", "teamwork", "explaining"],
      skills: ["speaking", "organizing", "spreadsheets"],
      activities: ["leading", "presenting"],
      preferences: ["group", "real_world"],
    },
    dimensions: ["communication", "problem_solving", "creativity"],
    skills: ["Communication and negotiation", "Basic finance and budgeting", "Understanding customers", "Leading and organising teams", "Decision-making with incomplete information"],
    qualifications: ["BBA / BMS / B.Com", "MBA (via CAT or other entrance exams)", "Any degree + startup experience via college E-Cells or incubators"],
    resources: ["Y Combinator Startup School (free, online)", "Khan Academy – Economics & Entrepreneurship", "Your college or school entrepreneurship cell"],
    projects: ["Run a small stall at a school fair and track profit", "Plan a business for a local problem", "Organise a fundraising event"],
    pathways: ["Entrepreneur / founder", "Product or business manager", "Marketing professional", "Management consultant"],
    roadmap: [
      { title: "Foundation", items: [
        { id: "bz-f1", kind: "skill", text: "Learn budgeting with a spreadsheet" },
        { id: "bz-f2", kind: "course", text: "Khan Academy: intro to economics" },
      ] },
      { title: "Build", items: [
        { id: "bz-b1", kind: "project", text: "Write a one-page plan for a business idea" },
        { id: "bz-b2", kind: "activity", text: "Talk to 10 potential customers about it" },
      ] },
      { title: "Apply", items: [
        { id: "bz-a1", kind: "project", text: "Run a real stall, event or online sale" },
        { id: "bz-a2", kind: "activity", text: "Lead a school club or event committee" },
      ] },
      { title: "Advance", items: [
        { id: "bz-v1", kind: "course", text: "Watch YC Startup School core lectures" },
        { id: "bz-v2", kind: "activity", text: "Pitch your idea at a competition" },
      ] },
    ],
  },
];

// ---------------------------------------------------------------------------
// Transparent matching
// ---------------------------------------------------------------------------

export interface MatchReason {
  source: string;
  label: string;
  points: number;
}

export interface DomainMatch {
  domain: CareerDomain;
  points: number;
  reasons: MatchReason[];
}

/** Points per assessment dimension at a score of 100 (scaled linearly). */
export const ASSESSMENT_WEIGHT = 3;

/**
 * Score each domain from the student's own inputs only:
 *  - each matching profile choice earns its field's weight
 *    (interest 3, subject 2, activity 2, strength/skill/preference 1);
 *  - each relevant self-assessment dimension earns score/100 × 3.
 * Every point is returned as a reason so the UI can show it.
 */
export function matchDomains(
  profile: CareerProfile,
  dims: DimensionScore[],
): DomainMatch[] {
  const labelOf = new Map<string, string>();
  for (const f of PROFILE_FIELDS) for (const o of f.options) labelOf.set(o.id, o.label);

  return CAREER_DOMAINS.map((domain) => {
    const reasons: MatchReason[] = [];
    for (const { field, title, weight } of PROFILE_FIELDS) {
      const wanted = domain.tags[field] ?? [];
      for (const id of profile[field]) {
        if (wanted.includes(id)) {
          reasons.push({ source: title, label: labelOf.get(id) ?? id, points: weight });
        }
      }
    }
    for (const d of dims) {
      if (d.score !== null && d.score > 0 && domain.dimensions.includes(d.dimension)) {
        const pts = Math.round((d.score / 100) * ASSESSMENT_WEIGHT * 10) / 10;
        reasons.push({ source: "Self-assessment", label: `${d.title} (${d.score}/100)`, points: pts });
      }
    }
    const points = Math.round(reasons.reduce((s, r) => s + r.points, 0) * 10) / 10;
    return { domain, points, reasons };
  })
    .filter((m) => m.points > 0)
    .sort((a, b) => b.points - a.points);
}

// ---------------------------------------------------------------------------
// Local persistence (this browser only; never sent to the backend)
// ---------------------------------------------------------------------------

export interface CareerState {
  profile: CareerProfile;
  answers: Answers;
  /** domain id → completed roadmap item ids */
  progress: Record<string, string[]>;
  selectedDomain: string | null;
}

export const STORAGE_KEY = "neuroband.career.v1";

export const EMPTY_STATE: CareerState = {
  profile: EMPTY_PROFILE,
  answers: {},
  progress: {},
  selectedDomain: null,
};

export function loadCareerState(): CareerState {
  if (typeof window === "undefined") return EMPTY_STATE;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return EMPTY_STATE;
    const parsed = JSON.parse(raw) as Partial<CareerState>;
    return {
      ...EMPTY_STATE,
      ...parsed,
      profile: { ...EMPTY_PROFILE, ...(parsed.profile ?? {}) },
    };
  } catch {
    return EMPTY_STATE;
  }
}

export function saveCareerState(state: CareerState): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

export function roadmapProgress(domain: CareerDomain, done: string[] = []) {
  const ids = domain.roadmap.flatMap((s) => s.items.map((i) => i.id));
  const completed = ids.filter((id) => done.includes(id)).length;
  return { completed, total: ids.length, pct: ids.length ? Math.round((completed / ids.length) * 100) : 0 };
}

export function profileFilled(p: CareerProfile): boolean {
  return PROFILE_FIELDS.some(({ field }) => p[field].length > 0);
}
