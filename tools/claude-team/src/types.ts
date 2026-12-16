export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export interface Traits {
  plan: 'none' | 'per-unit';
  selfReview: 'none' | 'checklist' | 'full-reviewer';
  tests: 'gates' | 'edge-cases';
  asksWhen: 'blocked' | 'any-ambiguity';
  turnsPerTask: number;        // positive integer
  maxActiveTickets: number;    // positive integer, default 5 (unused in slice 1)
}
export interface Persona {
  id: string; name: string; role: string; model: string; effort: Effort;
  tools: string[]; uses: string[]; traits: Traits;
  compactFocus: { keep: string[]; drop: string[] };
  character: string; duties: string; file: string;
}
export type TeamMessageType = 'question' | 'answer' | 'handoff' | 'proposal' | 'decision' | 'status';
export interface Message {
  id: string; channel: string; author: string; // 'you' | persona id | 'system'
  kind: 'text' | 'system' | 'status' | 'agreement' | 'team' | 'activity';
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
}
export interface Ticket {
  id: string;          // channel id, e.g. 'gil-006'
  key: string;         // 'GIL-006'
  title: string;
  openedBy: string;    // persona id
  at: string;
  status: 'open' | 'stopped' | 'ready-for-gate';
  members: string[];   // persona ids, PM first
  turnsUsed: number;
  turnCap: number;
}
export interface Agreement {
  id: string; persona: string; rule: string; why: string; withWhom: string;
  channel: string; at: string; status: 'pending' | 'accepted' | 'rejected';
}
export type TeamEvent =
  | { type: 'message'; message: Message }
  | { type: 'status'; persona: string; channel: string; status: 'idle' | 'working' }
  | { type: 'activity'; persona: string; channel: string; text: string }
  | { type: 'agreement'; agreement: Agreement }
  | { type: 'ticket'; ticket: Ticket };
