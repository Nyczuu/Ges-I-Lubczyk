export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export interface Traits {
  plan: 'none' | 'per-unit';
  selfReview: 'none' | 'checklist' | 'full-reviewer';
  tests: 'gates' | 'edge-cases';
  asksWhen: 'blocked' | 'any-ambiguity';
  turnsPerTask: number;        // positive integer
  maxActiveTickets: number;    // positive integer, default 5 (unused in slice 1)
}
export interface Team { id: string; name: string; lead?: string }
export interface Persona {
  id: string; name: string; role: string; model: string; effort: Effort;
  team?: string;               // a team id from teams.yml; not checked at load
  specialty?: string;          // one line, up to SPECIALTY_MAX characters
  tools: string[]; uses: string[]; traits: Traits;
  compactFocus: { keep: string[]; drop: string[] };
  character: string; duties: string; file: string;
}
export type TeamMessageType = 'question' | 'answer' | 'handoff' | 'proposal' | 'decision' | 'status';
export interface Message {
  id: string; channel: string; author: string; // 'you' | persona id | 'system'
  kind: 'text' | 'system' | 'status' | 'agreement' | 'team' | 'activity' | 'approval' | 'offer' | 'feedback' | 'scouting' | 'aie' | 'gap' | 'training' | 'brainstorm';
  text: string; at: string; agreementId?: string;
  type?: TeamMessageType;      // kind 'team' only
  to?: string;                 // persona id or 'you' (question, handoff, optionally proposal/decision; answers: the asker)
  replyTo?: string;            // message id (answer; follow-up question)
  thread?: string;             // root question id, set by the backend
  blocking?: boolean;          // question
  options?: string[];          // question, 1..4 short choices
  ref?: string;                // handoff: path to the artefact
  open?: string;               // handoff: what is still open
  why?: string;                // proposal, decision
  rejected?: string;           // proposal, decision: the alternative rejected
  escalatedFrom?: string;      // question rerouted to 'you'
  card?: 'cap' | 'gate' | 'overlap';  // set on system cards (kind 'team', type 'question', to 'you')
  approvalId?: string;         // kind 'approval'
  offerGroup?: string;         // kind 'offer': OfferGroup id
  proposalId?: string;         // kind 'feedback': ChangeProposal id
  cardId?: string;             // kind 'scouting': SuggestionCard id
  aieCardId?: string;          // kind 'aie': AieCard id
  gapCardId?: string;          // kind 'gap': GapCard id
  trainingCardId?: string;     // kind 'training': TrainingCard id
  brainstormCardId?: string;   // kind 'brainstorm': BrainstormCard id
  candidate?: string;          // iv- channels: the draft id of the tab it belongs to; absent means recruitment-wide
}
export interface Ticket {
  id: string;          // channel id, e.g. 'gil-006'
  key: string;         // 'GIL-006'
  title: string;
  openedBy: string;    // persona id
  at: string;
  status: 'open' | 'stopped' | 'ready-for-gate' | 'held';
  members: string[];   // persona ids, PM first
  turnsUsed: number;
  turnCap: number;
  gate?: 'approved';
  spec?: string;        // the spec path shown on the gate card
  worktree?: string;    // absolute path; absent on tickets opened before 2b
  branch?: string;
  base?: string;        // the PR base branch name, e.g. 'develop'
  files?: string[];     // declared by the Developer before changing code
  heldBy?: string;      // ticket id this one waits for
  pr?: string;          // draft PR url
}
export interface Approval {
  id: string; persona: string; channel: string; tool: string; why: string; at: string;
  status: 'pending' | 'approved' | 'denied';
}
export interface Agreement {
  id: string; persona: string; rule: string; why: string; withWhom: string;
  channel: string; at: string; status: 'pending' | 'accepted' | 'rejected' | 'retired' | 'promoted';
  retiredBy?: string;   // the AieCard id that retired it, or 'promote'
}
export type Stage = 'spec' | 'refine' | 'plan' | 'build' | 'review' | 'draft pr';
export interface RunSummary {
  runId: string; ticket: string; skill: string; status: string; result: string | null;
  startedAt: string; endedAt: string | null; costUsd: number; agents: number;
}
export interface RunAgent {
  role: string; model: string | null; description: string; durationMs: number; turns: number;
  costUsd: number; tokens: { input: number; cacheRead: number; cacheWrite: number; output: number };
}
export interface RunUnit { id: string; status: string; round: number; reviews: number; flagged: boolean }
export interface RunDetail extends RunSummary { units: RunUnit[]; agentList: RunAgent[]; orchestratorCostUsd: number }
export interface PersonaEdit {
  model?: string; effort?: Effort; team?: string; specialty?: string;
  traits?: Partial<Traits>;
}
export interface Change { persona: string; field: string; from: string; to: string; by: string; at: string }   // by: 'you' for profile edits, 'feedback FB-001' for applied cards
export type TeamEvent =
  | { type: 'message'; message: Message }
  | { type: 'status'; persona: string; channel: string; status: 'idle' | 'working' }
  | { type: 'activity'; persona: string; channel: string; text: string }
  | { type: 'agreement'; agreement: Agreement }
  | { type: 'ticket'; ticket: Ticket }
  | { type: 'approval'; approval: Approval }
  | { type: 'persona'; persona: Persona }
  | { type: 'offer'; group: OfferGroup }
  | { type: 'feedback'; session: FeedbackSession; proposal?: ChangeProposal }
  | { type: 'scouting'; session: ScoutingSession; card?: SuggestionCard }
  | { type: 'training'; session: TrainingSession; card?: TrainingCard }
  | { type: 'brainstorm'; session?: BrainstormSession; card?: BrainstormCard; superseded?: BrainstormCard[] }
  | { type: 'aie'; card: AieCard }
  | { type: 'gap'; card: GapCard }
  | { type: 'interview'; recruitment: Recruitment }
  | { type: 'org' }
  | { type: 'settings'; settings: TeamSettings };
export interface SkillEntry {
  name: string;            // what a persona puts in `uses`: '<skill>' for repo, '<plugin>:<skill>' for plugins
  kind: 'skill' | 'agent';
  source: string;          // 'repo' or 'plugin:<plugin>@<marketplace>'
  description: string;     // frontmatter description, single line, max 300 chars
}
export interface PersonaDraft {
  id: string; name: string; role: string; model: string; effort: Effort;
  team: string; specialty?: string;
  tools: string[]; uses: string[]; traits: Traits;
  compactFocus: { keep: string[]; drop: string[] };
  character: string; duties: string;
}
export interface Candidate {
  draft: PersonaDraft;
  pitch: string;                    // one line: how this candidate differs from the others
  reasons: Record<string, string>;  // uses entry -> why this role needs it (one per uses entry)
  skills: { name: string; source: string | null; installed: boolean; install?: string }[];  // one per uses entry, filled by the backend from the catalog
  warnings: string[];
}
export interface OfferGroup {
  id: string; by: string; channel: string; request: string;  // request: the developer message it answers (<= 300 chars)
  brief?: string;                   // HR's brief: why the team hires this role; every candidate reads it in its interview
  candidates: Candidate[];          // 2..3
  status: 'pending' | 'hired' | 'discarded' | 'superseded';
  hired?: string;                   // draft id of the hired candidate
  at: string;
}
export interface InterviewCandidate {
  draft: string;            // draft id: the tab's identity within the recruitment
  name: string;             // kept so a withdrawn tab still has a label once its group is gone
  group: string;            // the OfferGroup id that last offered it
  status: 'open' | 'rejected' | 'withdrawn' | 'hired';
  reason?: string;          // reject: optional single line, <= 300 chars
  turnsUsed: number;
}
/** A recruitment interview (`iv-NNN` channel): one tab per candidate of an offer and its revisions. */
export interface Recruitment {
  id: string; key: string;  // 'iv-001' / 'IV-001'
  hr: string;               // the HR persona id
  hrChannel: string;        // the channel the offers are posted in (dm-<hr>)
  role: string;
  groups: string[];         // OfferGroup ids, oldest first; the last one is current
  candidates: InterviewCandidate[];
  status: 'open' | 'hired' | 'closed';
  at: string;
}
export interface FeedbackSession {
  id: string;            // channel id 'fb-001'
  key: string;           // 'FB-001'
  persona: string;       // the subject persona id
  hr: string;            // the HR persona id running it
  feedback: string;      // the developer's text (1..1000 chars)
  status: 'open' | 'proposed' | 'applied' | 'dropped' | 'closed';
  turnsUsed: number;     // persona turns in this session (HR + subject)
  at: string;
}
export interface ChangeProposal {
  id: string; session: string;
  edit?: PersonaEdit;                          // model / effort / traits (slice 3 shape)
  character?: string; duties?: string;         // full replacement text
  agreement?: { rule: string; why: string };
  situation: string; behaviour: string; impact: string;
  status: 'pending' | 'applied' | 'dropped' | 'superseded';
  at: string;
}

/** How far a suggested skill's source can be trusted: already installed, from a known marketplace, or fetched and reviewed. */
export type Trust = 'installed' | 'known-marketplace' | 'reviewed';
export interface MarketplacePlugin { name: string; marketplace: string; description: string; category?: string; repo?: string; installed: boolean }
export interface RepoSnapshot { repo: string; stars: number; pushedAt: string; at: string }
export interface RepoHit {
  repo: string; description: string; stars: number; pushedAt: string; url: string; archived: boolean;
  growth?: { stars: number; days: number };
}
export interface SourceFetch {
  repo: string; sha: string; path: string;
  marketplace?: { name: string; plugins: string[] };   // plugins: only those whose source is inside the clone
  external?: string[];                                // marketplace plugins whose source points outside the clone
  links?: string[];                                   // git symlinks (120000) and gitlinks (160000) in the tree
  risky: string[]; by: string; at: string;
}
export interface SourceReview { repo: string; sha: string; verdict: 'ok' | 'reject'; notes: string; by: string; at: string }
export interface ScoutingSession {
  id: string; key: string;          // 'sc-001' / 'SC-001'
  personas: string[]; hr: string; rnd: string; aie: string;
  request: string; origin: 'developer' | 'hr' | 'feedback'; includeSkipped: boolean;
  status: 'open' | 'proposed' | 'closed'; turnsUsed: number; at: string;
}
export interface SkillSuggestion {
  id: string; uses: string; plugin?: string; marketplace?: string; repo?: string; sha?: string;
  adds: string; why: string; overlap: string; trust: Trust; install: string | null;
  status: 'pending' | 'added' | 'skipped';
}
export interface SuggestionCard {
  id: string; session: string; persona: string; items: SkillSuggestion[];
  status: 'pending' | 'decided' | 'superseded'; at: string;
}
export interface SkipRecord { persona: string; uses: string; at: string }
export interface TrainingUsage { duties: number; uses: number; tools: number; toolsAdded: number }
export interface FitRecord { verdict: 'fits' | 'sharpen' | 'outside'; specialty?: string; reason: string; by: string; at: string }
export interface ToolReview { tool: string; verdict: 'ok' | 'reject'; notes: string; by: string; at: string }
export interface TrainingSession {
  id: string; key: string;                 // 'tr-001' / 'TR-001'
  persona: string; request: string; origin: 'developer' | 'hr';
  hr: string; rnd?: string; aie: string; lead?: string;  // no rnd: the subject is the only R&D; no lead: the developer judges fit
  fit?: FitRecord; toolReviews: ToolReview[];
  status: 'open' | 'proposed' | 'closed'; turnsUsed: number; at: string;
}
export interface TrainingTool { tool: string; why: string; review: string }   // review: the AI Engineer's notes
export interface TrainingCard {
  id: string; session: string; persona: string; kind: 'training' | 'recruit';
  duties?: string; skills?: SkillSuggestion[]; tools?: TrainingTool[]; specialty?: string;
  fit?: FitRecord; extension?: string; usage?: TrainingUsage;          // kind 'training'
  reason?: string; role?: string; team?: string;                         // kind 'recruit' (specialty shared)
  status: 'pending' | 'applied' | 'dropped' | 'recruited' | 'dismissed' | 'superseded'; at: string;
}

export interface BrainstormIdea { title: string; text: string }
/** What a brainstorm produces: a new ticket through the PM, or the answer to one open question in a ticket. */
export type BrainstormOutcome =
  | { kind: 'ticket' }
  | { kind: 'answer'; ticket: string; question: string; asker: string };
export interface BrainstormSession {
  id: string; key: string;                         // 'bs-001' / 'BS-001'
  topic: string; context?: string;
  origin: 'developer' | 'question' | 'proposal'; proposedBy?: string; source?: string;  // source: the channel it came from
  outcome: BrainstormOutcome;
  lead: string; techLead: string; members: string[];   // members always include lead and techLead
  suggested: string[];                                  // hint for the lead
  phase: 'lineup' | 'ideas' | 'discussion' | 'proposed' | 'closed';
  ideas: Record<string, BrainstormIdea[] | 'passed'>;
  turnsUsed: number; turnCap: number; closedReason?: string; at: string;
}
export interface BrainstormOption { title: string; description: string; pros: string; cons: string; supporters: string[] }
export interface BrainstormCard {
  id: string; kind: 'proposal' | 'lineup' | 'outcome'; channel: string; session?: string;   // proposal: no session until started
  by?: string; topic?: string; why?: string; question?: string; suggested?: string[];      // proposal
  members?: string[];                                                                      // lineup (why shared)
  summary?: string; options?: BrainstormOption[]; recommended?: number; recommendWhy?: string;
  consensus?: boolean; dissent?: string; chosen?: number;                                  // outcome
  status: 'pending' | 'started' | 'declined' | 'confirmed' | 'accepted' | 'dropped' | 'superseded';
  at: string;
}

/** Team-wide numbers the AI Engineer may tune. */
export interface TeamSettings { compactAt: number; ticketTurnCap: number; sweepHours: number; gapTurnsPerDay: number }
export type AieItemStatus = 'pending' | 'applied' | 'skipped';
export type MemoryItem =
  | { id: string; action: 'merge'; agreements: string[]; rule: string; why: string; status: AieItemStatus }
  | { id: string; action: 'retire'; agreement: string; why: string; status: AieItemStatus }
  | { id: string; action: 'promote'; agreement: string; file: string; why: string; status: AieItemStatus };
export type TuningItem =
  | { id: string; target: 'team'; key: keyof TeamSettings; value: number; from: number; why: string; status: AieItemStatus }
  | { id: string; target: 'persona'; persona: string; key: 'turnsPerTask' | 'maxActiveTickets'; value: number; from: number; why: string; status: AieItemStatus }
  | { id: string; target: 'persona'; persona: string; key: 'compactFocus'; value: { keep: string[]; drop: string[] }; from: { keep: string[]; drop: string[] }; why: string; status: AieItemStatus };
export interface AieCard {
  id: string;
  key: string;                      // 'MC-001' (memory) or 'TC-001' (tuning)
  kind: 'memory' | 'tuning';
  by: string; channel: string;
  persona?: string;                 // memory cards only
  evidence: string;
  items: (MemoryItem | TuningItem)[];
  status: 'pending' | 'decided' | 'superseded';
  at: string;
}
export interface PersonaStatsRecord {
  persona: string; turns: number; tickets: Record<string, number>; asks: Record<string, number>;
  compactions: number; reasked: number; capStops: number; turnsPerTaskStops: number;
  /** Turns whose result reported a cost, and the cost of all runs (turns and compactions), in USD. */
  costed: number; costUsd: number;
}
/** One persona's counters for one local day (`YYYY-MM-DD`); kept 30 days. */
export interface DailyStats {
  persona: string; day: string;
  turns: number; costed: number; costUsd: number;
  compactions: number; reasked: number; capStops: number; turnsPerTaskStops: number;
}
/** A question counted as a re-ask: its text (at most 200 characters), the ticket key and when. */
export interface ReaskEntry { text: string; ticket: string; at: string }
export type GapKind = 'empty-team' | 'overload' | 'escalations' | 'skills-unowned' | 'single' | 'no-lead' | 'no-team' | 'lead-outside';
export interface DetectedGap {
  key: string; kind: GapKind; measure: number; detail: string; wakes: boolean;
  team?: string; persona?: string;
  data?: { questions?: string[]; skills?: { name: string; description: string }[]; tickets?: string[] };
}

export interface GapRecord {
  id: string; key: string; kind: GapKind; measure: number; detail: string; team?: string; persona?: string; wakes: boolean;
  firstSeen: string; status: 'open' | 'proposed' | 'dismissed' | 'resolved';
  offers: number; dismissedAt?: string; dismissedMeasure?: number; reason?: string; cardId?: string;
  /** Set while `proposed` once its card left pending (recruited or applied): the measure then; a higher one reopens the gap. */
  settledMeasure?: number;
}

/** HR's answer to a gap: hire a new persona or retrain an existing one. */
export interface GapCard {
  id: string;
  key: string;                      // 'GC-001'
  gap: string;                      // the GapRecord id, 'G-001'
  by: string; channel: string;      // the HR persona and its dm channel
  proposal: 'hire' | 'retrain';
  role: string;
  team: string;                     // hire: the new persona's team; retrain: the persona's own team ('' when it has none)
  specialty?: string;
  persona?: string;                 // retrain only
  uses: { entry: string; reason: string }[];
  why: string;                      // single line, contains the gap's measure
  status: 'pending' | 'recruited' | 'applied' | 'dismissed' | 'superseded';
  offerGroup?: string;              // recruit: the OfferGroup it led to
  at: string;
}
export type HealthWindow = '7d' | '30d' | 'all';
export type HealthMetric = 'compactions' | 'reasked' | 'capStops' | 'perTurnUsd';
/** One persona in the team health view; counts are `null` when it had no turns in the window. */
export interface HealthRow {
  persona: string; name: string; role: string; model: string; effort: Effort;
  turns: number | null; compactions: number | null; reasked: number | null;
  /** Cap stops and turns-per-task stops together. */
  capStops: number | null;
  perTurnUsd: number | null; costUsd: number | null; costed: number;
  /** Turns per day over the window, oldest first; empty for `all`. */
  spark: number[];
  agreements: number; nearDuplicates: number;
  flags: HealthMetric[];
  tunedAt: string | null;
  reasks: ReaskEntry[];
  /** The last three changes, newest first. */
  changes: Change[];
}
/** A team of the health view; `id: null` is "no team". */
export interface HealthTeam { id: string | null; name: string; lead?: string; gaps: GapKind[]; rows: HealthRow[] }
export interface HealthView {
  window: HealthWindow;
  teams: HealthTeam[];
  medians: Record<HealthMetric, number | null>;
  costUsd: number;
  /** Cost in the same-length window before; null for `all` or when that window has no rows. */
  prevCostUsd: number | null;
  settings: { key: keyof TeamSettings; value: number; overridden: boolean }[];
}
