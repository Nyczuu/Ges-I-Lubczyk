import type { Message, Persona, Ticket, TeamMessageType } from '../types.ts';

export const WORD_LIMIT = 150;
const MAX_ROUNDS = 2;
const TYPES: TeamMessageType[] = ['question', 'answer', 'handoff', 'proposal', 'decision', 'status'];
const FREE_TEXT = ['text', 'open', 'why', 'rejected'] as const;

type Ctx = { author: Persona; ticket: Ticket; personas: Persona[]; channelLog: Message[] };
type Result = { ok: true; message: Omit<Message, 'id' | 'at'> } | { ok: false; error: string };
const fail = (error: string): Result => ({ ok: false, error });
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const oneLine = (s: string) => !/[\r\n]/.test(s);
const threadOf = (m: Message) => m.thread ?? m.id;

/** Names the valid addressees (persona ids other than the author's own). */
function unknownAddressee(to: string, personas: { id: string }[], allowYou: boolean, author: string): string {
  const ids = [...personas.map((p) => p.id).filter((id) => id !== author), ...(allowYou ? ['you'] : [])];
  return `unknown addressee "${to}"; use one of: ${ids.join(', ')}`;
}

export function validateTeamMessage(input: unknown, ctx: Ctx): Result {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const type = raw.type as TeamMessageType;
  if (!TYPES.includes(type)) {
    return fail(`unknown type "${String(raw.type)}"; use question, answer, handoff, proposal, decision or status`);
  }
  const { author, ticket, personas, channelLog } = ctx;
  const m: Omit<Message, 'id' | 'at'> = { channel: ticket.id, author: author.id, kind: 'team', type, text: '' };
  const missing = (f: string) => fail(`${type} needs ${f}`);

  const text = str(raw.text);
  const needText = () => (text === undefined ? missing('text') : undefined);

  if (type === 'question') {
    const to = str(raw.to);
    if (to === undefined) return missing('to');
    const e = needText();
    if (e) return e;
    if (typeof raw.blocking !== 'boolean') return missing('blocking');
    if (to === author.id) return fail('a question cannot be addressed to yourself');
    if (to !== 'you' && !personas.some((p) => p.id === to)) return fail(unknownAddressee(to, personas, true, author.id));
    m.to = to;
    m.blocking = raw.blocking;
    if (raw.options !== undefined) {
      const o = raw.options;
      if (!Array.isArray(o) || o.length < 1 || o.length > 4 || o.some((x) => typeof x !== 'string' || x.trim() === '')) {
        return fail('options must be 1 to 4 non-empty choices');
      }
      if ((o as string[]).some((x) => !oneLine(x))) return fail('options must be a single line');
      if ((o as string[]).some((x) => x.length > 40)) return fail('options must be at most 40 characters each');
      m.options = o as string[];
    }
    const replyTo = str(raw.replyTo);
    if (replyTo !== undefined) {
      const ref = channelLog.find((x) => x.id === replyTo);
      if (!ref) return fail(`replyTo "${replyTo}" is not a message in this channel`);
      m.replyTo = replyTo;
      m.thread = threadOf(ref);
    }
  } else if (type === 'answer') {
    const replyTo = str(raw.replyTo);
    if (replyTo === undefined) return missing('replyTo');
    const q = channelLog.find((x) => x.id === replyTo);
    if (!q || q.kind !== 'team' || q.type !== 'question') return fail('replyTo must point at a question in this channel');
    if (q.to !== author.id) {
      const name = personas.find((p) => p.id === q.to)?.name ?? 'the developer';
      return fail(`only ${name} can answer this question`);
    }
    const e = needText();
    if (e) return e;
    m.replyTo = replyTo;
    m.to = q.author;
    m.thread = threadOf(q);
  } else if (type === 'handoff') {
    const to = str(raw.to);
    if (to === undefined) return missing('to');
    const e = needText();
    if (e) return e;
    const ref = str(raw.ref);
    if (ref === undefined) return missing('ref');
    if (to === author.id) return fail('a handoff cannot be addressed to yourself');
    if (!personas.some((p) => p.id === to)) return fail(unknownAddressee(to, personas, false, author.id));
    if (!oneLine(ref)) return fail('ref must be a single line');
    m.to = to;
    m.ref = ref;
  } else if (type === 'proposal' || type === 'decision') {
    const e = needText();
    if (e) return e;
    const why = str(raw.why);
    if (why === undefined) return missing('why');
    m.why = why;
    // Optional: a proposal or decision addressed to a persona is delivered to it like a handoff.
    const to = str(raw.to);
    if (to !== undefined) {
      if (to === author.id) return fail(`a ${type} cannot be addressed to yourself`);
      if (!personas.some((p) => p.id === to)) return fail(unknownAddressee(to, personas, false, author.id));
      m.to = to;
    }
  } else {
    const e = needText();
    if (e) return e;
  }

  m.text = text as string;
  if (type === 'handoff' && str(raw.open) !== undefined) m.open = raw.open as string;
  if ((type === 'proposal' || type === 'decision') && str(raw.rejected) !== undefined) m.rejected = raw.rejected as string;

  if (m.why !== undefined && !oneLine(m.why)) return fail('why must be a single line');
  if (m.rejected !== undefined && !oneLine(m.rejected)) return fail('rejected must be a single line');

  let n = 0;
  for (const f of FREE_TEXT) {
    const v = m[f];
    if (v) n += v.trim().split(/\s+/).filter(Boolean).length;
  }
  if (n > WORD_LIMIT) {
    return fail(`message has ${n} words; the limit is ${WORD_LIMIT} — shorten it and point at files instead of quoting them`);
  }

  if (type === 'question' && m.to !== 'you' && m.thread !== undefined) {
    const pair = [author.id, m.to as string].sort().join('|');
    const rounds = channelLog.filter(
      (x) => x.kind === 'team' && x.type === 'question' && x.to !== 'you' && x.to !== undefined &&
        threadOf(x) === m.thread && [x.author, x.to].sort().join('|') === pair,
    ).length;
    if (rounds >= MAX_ROUNDS) {
      m.escalatedFrom = m.to;
      m.to = 'you';
    }
  }
  return { ok: true, message: m };
}

const quote = (s: string) => s.slice(0, 80);

/** A persona's turn input for one message; the header carries the message id so the persona can reply to it. */
export function renderForInput(m: Message, ctx: { personas: Persona[]; ticket: Ticket; question?: Message }): string {
  const key = ctx.ticket.key;
  if (m.author === 'you') {
    if (m.replyTo && ctx.question) {
      return `[${key} · id ${m.id} · the developer answered your question "${quote(ctx.question.text)}"]\n${m.text}`;
    }
    return `[${key} · id ${m.id} · from the developer]\n${m.text}`;
  }
  const p = ctx.personas.find((x) => x.id === m.author);
  const who = p ? `${p.name} (${p.role})` : m.author;
  const lines = [`[${key} · id ${m.id} · from ${who} · ${m.type ?? m.kind}]`, m.text];
  if (m.ref) lines.push(`ref: ${m.ref}`);
  if (m.open) lines.push(`open: ${m.open}`);
  if (m.why) lines.push(`why: ${m.why}`);
  if (m.rejected) lines.push(`rejected: ${m.rejected}`);
  if (m.blocking) lines.push('blocking: yes');
  if (m.options?.length) lines.push(`options: ${m.options.join(' | ')}`);
  if (m.replyTo && ctx.question) lines.push(`in reply to: "${quote(ctx.question.text)}"`);
  return lines.join('\n');
}
