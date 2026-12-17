import path from 'node:path';
import { describeFocus, validateEvidence, validateMemoryCard, validateTuningCard } from '../aie/cards.ts';
import { listKnowledgeFiles, promoteRule } from '../kb/promote.ts';
import { applyCompactFocus, applyPersonaEdit, personaEvent, repoRelative } from '../personas-edit.ts';
import { AlreadyDecided, NotFound } from '../state/agreements.ts';
import type { RouterDeps } from '../router.ts';
import type { AieCard, Agreement, MemoryItem, Persona, PersonaStatsRecord, TeamSettings, TuningItem } from '../types.ts';
import { BadRequest, Conflict, type DeskHost } from './ticket-router.ts';

const ROLE = 'AI Engineer';

type Failure = { ok: false; status: 400 | 403; error: string };
export type AieCardResult = { ok: true; card: AieCard } | Failure;
export interface PersonaTunables {
  id: string; name: string; role: string; turnsPerTask: number; maxActiveTickets: number; compactFocus: { keep: string[]; drop: string[] };
}
export type AieStatsResult = { ok: true; stats: PersonaStatsRecord[]; settings: TeamSettings; personas: PersonaTunables[] } | Failure;
export type AieAgreementsResult = { ok: true; agreements: Agreement[] } | Failure;
export type PromoteResult = { agreement: Agreement; file: string };

const FORBIDDEN: Failure = { ok: false, status: 403, error: 'only the AI Engineer can do this, in its own channel' };

/** A caller error from validation as a 400; anything else is a real failure and is rethrown. */
function asFailure(e: unknown): Failure {
  if (e instanceof BadRequest) return { ok: false, status: 400, error: e.message };
  throw e;
}

const fields = (input: unknown, allowed: string[]): Record<string, unknown> => {
  const o = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!allowed.includes(k)) throw new BadRequest(`unknown field ${k}`);
  return o;
};

/**
 * The AI Engineer's memory-cleanup and tuning cards (in its own `dm-<id>` channel): the tools that read stats and
 * agreements and propose cards, and the developer's item-by-item apply or skip.
 */
export class AieDesk {
  private host: DeskHost;

  constructor(host: DeskHost) {
    this.host = host;
  }

  private get d(): RouterDeps {
    return this.host.deps;
  }

  private persona(id: string): Persona | undefined {
    return this.d.personas.find((p) => p.id === id);
  }

  /** The caller when it holds exactly the AI Engineer role and calls from its own direct channel. */
  private member(author: string, channel: string): Persona | undefined {
    const p = this.persona(author);
    return p && p.role === ROLE && channel === `dm-${p.id}` ? p : undefined;
  }

  private emit(card: AieCard): void {
    this.d.emit({ type: 'aie', card });
  }

  private status(channel: string, text: string): void {
    this.host.post({ channel, author: 'system', kind: 'status', text });
  }

  /** read_stats: every stats record, the team settings, and each persona's current tunable values. */
  readStats(author: string, channel: string): AieStatsResult {
    if (!this.member(author, channel)) return FORBIDDEN;
    return {
      ok: true, stats: this.d.stats.all(), settings: this.d.settings.get(),
      personas: this.d.personas.map((p) => ({
        id: p.id, name: p.name, role: p.role, turnsPerTask: p.traits.turnsPerTask, maxActiveTickets: p.traits.maxActiveTickets,
        compactFocus: structuredClone(p.compactFocus),
      })),
    };
  }

  /** list_agreements: one persona's accepted agreements, with their ids. */
  listAgreements(author: string, channel: string, subject: unknown): AieAgreementsResult {
    if (!this.member(author, channel)) return FORBIDDEN;
    const p = typeof subject === 'string' ? this.persona(subject) : undefined;
    if (!p) return { ok: false, status: 400, error: `unknown persona ${String(subject)}` };
    return { ok: true, agreements: this.d.agreements.accepted(p.id) };
  }

  /** propose_memory: one card of merge, retire and promote items for one persona. */
  proposeMemory(author: string, channel: string, input: unknown): AieCardResult {
    if (!this.member(author, channel)) return FORBIDDEN;
    try {
      const o = fields(input, ['persona', 'evidence', 'items']);
      const subject = typeof o.persona === 'string' ? this.persona(o.persona) : undefined;
      if (!subject) throw new BadRequest(`unknown persona ${String(o.persona)}`);
      const evidence = validateEvidence(o.evidence);
      const items = validateMemoryCard(o.items, {
        persona: subject, accepted: this.d.agreements.accepted(subject.id), kbFiles: listKnowledgeFiles(this.d.repoRoot),
      });
      return { ok: true, card: this.post({ kind: 'memory', by: author, channel, persona: subject.id, evidence, items }, `Memory cleanup for ${subject.name}`) };
    } catch (e) {
      return asFailure(e);
    }
  }

  /** propose_tuning: one card of team and persona values, each citing the stat behind it. */
  proposeTuning(author: string, channel: string, input: unknown): AieCardResult {
    if (!this.member(author, channel)) return FORBIDDEN;
    try {
      const o = fields(input, ['evidence', 'items']);
      const evidence = validateEvidence(o.evidence);
      const items = validateTuningCard(o.items, { settings: this.d.settings.get(), personas: this.d.personas });
      const n = items.length;
      return { ok: true, card: this.post({ kind: 'tuning', by: author, channel, evidence, items }, `Tuning proposal: ${n} change${n === 1 ? '' : 's'}`) };
    } catch (e) {
      return asFailure(e);
    }
  }

  /** Stores the card, emits the cards it superseded and the card itself, then posts the card message. */
  private post(o: Omit<AieCard, 'id' | 'key' | 'status' | 'at'>, text: string): AieCard {
    const store = this.d.aieCards;
    const before = store.pending().filter((c) => c.kind === o.kind && c.persona === o.persona).map((c) => c.id);
    const card = store.propose(o);
    for (const id of before) {
      const old = store.get(id);
      if (old) this.emit(old);
    }
    // The card first, so the message never arrives before what it shows.
    this.emit(card);
    this.host.post({ channel: o.channel, author: o.by, kind: 'aie', text, aieCardId: card.id });
    return card;
  }

  /** The developer's cards: every one, or only those still pending. */
  cards(): AieCard[] {
    return this.d.aieCards.all();
  }

  pendingCards(): AieCard[] {
    return this.d.aieCards.pending();
  }

  /**
   * The developer applies or skips one item. Apply changes what the item names first and marks the item afterwards,
   * so on any failure the item stays pending. Throws `NotFound`, `Conflict` (already decided the other way, a
   * superseded card, an agreement that changed since the card), `BadRequest` (promote target) or `UnsupportedLayout`.
   */
  decideItem(cardId: string, itemId: string, action: 'apply' | 'skip'): AieCard {
    const card = this.d.aieCards.get(cardId);
    if (!card) throw new NotFound(cardId);
    const item = card.items.find((i) => i.id === itemId);
    if (!item) throw new NotFound(itemId);
    const status = action === 'apply' ? 'applied' : 'skipped';
    // A repeated click returns the card as it is, without applying again.
    if (item.status === status) return card;
    if (card.status !== 'pending' || item.status !== 'pending') {
      throw new Conflict(`the item is already ${card.status === 'superseded' ? 'superseded' : item.status}`);
    }
    if (action === 'apply') {
      if (card.kind === 'memory') this.applyMemory(card, item as MemoryItem);
      else this.applyTuning(card, item as TuningItem);
    }
    let decided: AieCard;
    try {
      decided = this.d.aieCards.decideItem(cardId, itemId, status);
    } catch (e) {
      if (e instanceof AlreadyDecided) throw new Conflict('the item is already decided');
      throw e;
    }
    this.emit(decided);
    return decided;
  }

  /** The agreements, each still accepted for `persona`; a `Conflict` naming the first that changed since the card. */
  private stillAccepted(persona: string, ids: string[]): Agreement[] {
    const accepted = this.d.agreements.accepted(persona);
    return ids.map((id) => {
      const a = accepted.find((x) => x.id === id);
      if (!a) throw new Conflict(`agreement ${id} changed; ask for a new card`);
      return a;
    });
  }

  private applyMemory(card: AieCard, item: MemoryItem): void {
    const d = this.d;
    const persona = card.persona!;
    const at = new Date().toISOString();
    if (item.action === 'promote') {
      const [a] = this.stillAccepted(persona, [item.agreement]);
      this.promote(a!, item.file, card.key);
      this.status(card.channel, `${item.file} changed; commit it.`);
      return;
    }
    if (item.action === 'retire') {
      const [a] = this.stillAccepted(persona, [item.agreement]);
      d.emit({ type: 'agreement', agreement: d.agreements.retire(persona, a!.id, card.id, 'retired') });
      d.changes.append([{ persona, field: 'agreements', from: a!.rule, to: 'retired', by: card.key, at }]);
      this.status(card.channel, `Retired an agreement of ${this.persona(persona)?.name ?? persona}.`);
      return;
    }
    const old = this.stillAccepted(persona, item.agreements);
    // One write: the merged agreement and the retired ones land together, or not at all.
    const { merged, retired } = d.agreements.merge(persona, item.agreements, { rule: item.rule, why: item.why, withWhom: 'you', channel: card.channel }, card.id);
    d.emit({ type: 'agreement', agreement: merged });
    for (const a of retired) d.emit({ type: 'agreement', agreement: a });
    d.changes.append([{ persona, field: 'agreements', from: old.map((a) => a.rule).join(' | '), to: item.rule, by: card.key, at }]);
    this.status(card.channel, `Merged ${old.length} agreements of ${this.persona(persona)?.name ?? persona} into one.`);
  }

  /**
   * Marks the agreement promoted, then appends its rule to the knowledge-base file; when the append fails the
   * agreement is accepted again and the error rethrown. `by` credits the change log.
   */
  private promote(a: Agreement, file: string, by: string): Agreement {
    const d = this.d;
    const promoted = d.agreements.retire(a.persona, a.id, 'promote', 'promoted');
    try {
      promoteRule({ repoRoot: d.repoRoot, file, rule: a.rule, why: a.why, persona: this.persona(a.persona)?.name ?? a.persona, at: new Date().toISOString() });
    } catch (e) {
      d.agreements.restore(a.persona, a.id);
      throw e;
    }
    d.emit({ type: 'agreement', agreement: promoted });
    d.changes.append([{ persona: a.persona, field: 'agreements', from: a.rule, to: `promoted to ${file}`, by, at: new Date().toISOString() }]);
    return promoted;
  }

  private applyTuning(card: AieCard, item: TuningItem): void {
    const d = this.d;
    const at = new Date().toISOString();
    if (item.target === 'team') {
      const before = d.settings.get()[item.key];
      // The `settings` event comes from the store's listener (watchSettings), not from here.
      d.settings.set(item.key, item.value);
      if (before !== item.value) d.changes.append([{ persona: 'team', field: item.key, from: String(before), to: String(item.value), by: card.key, at }]);
      this.status(card.channel, `Set ${item.key} to ${item.value} (was ${before}).`);
      return;
    }
    const p = this.persona(item.persona);
    if (!p) throw new Conflict(`${item.persona} is no longer on the team; ask for a new card`);
    const file = path.join(d.personasDir, p.file);
    let changed: boolean;
    if (item.key === 'compactFocus') {
      const from = describeFocus(p.compactFocus);
      changed = applyCompactFocus(file, item.value).changed;
      if (changed) {
        p.compactFocus = structuredClone(item.value);
        d.changes.append([{ persona: p.id, field: 'compactFocus', from, to: describeFocus(item.value), by: card.key, at }]);
      }
    } else {
      const changes = applyPersonaEdit(file, p, { traits: { [item.key]: item.value } }, card.key);
      changed = changes.length > 0;
      if (changed) d.changes.append(changes);
    }
    if (changed) d.emit({ type: 'persona', persona: personaEvent(p) });
    this.status(card.channel, changed
      ? `Set ${p.name}'s ${item.key}. ${repoRelative(d.repoRoot, file)} changed; commit it.`
      : `${p.name}'s ${item.key} is already set.`);
  }

  /**
   * The developer promotes one accepted agreement from the profile: the same path as a promote item, without a card,
   * credited to 'you'. Throws `Conflict` (not accepted), `BadRequest` (target file) or `NotFound` (unknown persona).
   */
  promoteOne(agreementId: string, persona: string, file: string): PromoteResult {
    if (!this.persona(persona)) throw new NotFound(persona);
    const a = this.d.agreements.accepted(persona).find((x) => x.id === agreementId);
    if (!a) throw new Conflict(`agreement ${agreementId} is not accepted`);
    return { agreement: this.promote(a, file, 'you'), file };
  }

  knowledgeFiles(): string[] {
    return listKnowledgeFiles(this.d.repoRoot);
  }
}
