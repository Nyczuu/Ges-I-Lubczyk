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
export interface Message {
  id: string; channel: string; author: string; // 'you' | persona id | 'system'
  kind: 'text' | 'system' | 'status' | 'agreement'; text: string; at: string; agreementId?: string;
}
export interface Agreement {
  id: string; persona: string; rule: string; why: string; withWhom: string;
  channel: string; at: string; status: 'pending' | 'accepted' | 'rejected';
}
export type TeamEvent =
  | { type: 'message'; message: Message }
  | { type: 'status'; persona: string; channel: string; status: 'idle' | 'working' }
  | { type: 'activity'; persona: string; channel: string; text: string }
  | { type: 'agreement'; agreement: Agreement };
