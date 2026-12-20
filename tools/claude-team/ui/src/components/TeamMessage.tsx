import type { Message, TeamMessageType } from '../../../src/types.ts';
import { isCapCard, time, type PersonaView } from '../state.ts';
import { Icon, type IconName } from './icons.tsx';
import { Mentions } from './Mentions.tsx';

export type CapAction = 'continue' | 'stop';
export type OverlapAction = 'parallel' | 'hold';

interface Props {
  m: Message;
  personas: PersonaView[];
  /** True while this is an open question to the developer. */
  open: boolean;
  /** The question the inbox jumped to. */
  focused: boolean;
  onAnswer: (m: Message, option: string) => void;
  onReply: (m: Message) => void;
  onCap: (action: CapAction) => void;
  onGate: () => void;
  onOverlap: (action: OverlapAction) => void;
  /** Opens a persona's direct chat, from an `@id` in the message. */
  onOpenPersona: (id: string) => void;
  /** A live brainstorm bound to this question, shown instead of the brainstorm button. */
  bound?: { id: string; key: string };
  /** Starts a brainstorm on this question; absent outside ticket channels. */
  onBrainstorm?: (m: Message) => void;
  onOpenChannel?: (id: string) => void;
}

const TYPE_ICON: Record<TeamMessageType, IconName> = {
  question: 'ask', answer: 'reply', handoff: 'handoff', proposal: 'proposal', decision: 'decision', status: 'status',
};

function Field({ label, value, mono }: { label: string; value: string | undefined; mono?: boolean }) {
  if (!value) return null;
  return (
    <div class="fld">
      <span class="k">{label}</span>
      <span class={mono ? 'v mono' : 'v'}>{value}</span>
    </div>
  );
}

/** A typed team message (`kind: 'team'`). Every persona-written value is rendered as a text node. */
export function TeamMessage({ m, personas, open, focused, onAnswer, onReply, onCap, onGate, onOverlap, onOpenPersona, bound, onBrainstorm, onOpenChannel }: Props) {
  const nameOf = (id: string): string => (id === 'you' ? 'you' : personas.find((p) => p.id === id)?.name ?? id);
  const author = personas.find((p) => p.id === m.author);
  const type: TeamMessageType = m.type ?? 'status';
  const toYou = type === 'question' && m.to === 'you';
  const cap = isCapCard(m);
  const card = m.card ?? (cap ? 'cap' : undefined);
  const options = m.options ?? [];

  const fields = (
    <>
      <Field label="ref" value={m.ref} mono />
      <Field label="open" value={m.open} />
      <Field label="why" value={m.why} />
      <Field label="rejected" value={m.rejected} />
    </>
  );

  return (
    <li class={`m team${focused ? ' focused' : ''}`} data-id={m.id} tabIndex={focused ? -1 : undefined}>
      <div class="meta">
        <span class="who">{author ? author.name : m.author}</span>
        {author && <span class="role">{author.role}</span>}
        <span class={`type${toYou && open ? ' y' : ''}`}>
          <Icon name={TYPE_ICON[type]} />
          {type}
        </span>
        {m.to && <span class="to">→ {nameOf(m.to)}</span>}
        {m.blocking && <span class="mono">blocking</span>}
        <time class="mono" dateTime={m.at}>{time(m.at)}</time>
      </div>
      {m.escalatedFrom && <div class="mono">escalated from {nameOf(m.escalatedFrom)}</div>}
      {toYou && open ? (
        <div class="card" aria-label={card === 'cap' ? 'turn cap, waiting on you' : card ? `${card}, waiting on you` : 'question waiting on you'}>
          <div class="rule">{author ? <Mentions text={m.text} personas={personas} onOpen={onOpenPersona} /> : m.text}</div>
          {fields}
          <div class="btns">
            {card === 'cap' ? (
              <>
                <button type="button" class="b p" onClick={() => onCap('continue')}><Icon name="play" />continue</button>
                <button type="button" class="b" onClick={() => onCap('stop')}><Icon name="stop" />stop</button>
              </>
            ) : card === 'gate' ? (
              <>
                <button type="button" class="b p" onClick={onGate}><Icon name="check" />approve</button>
                <button type="button" class="b g" onClick={() => onReply(m)}><Icon name="reply" />reply</button>
              </>
            ) : card === 'overlap' ? (
              // A plain reply to an overlap card is refused by the server, so there is no reply button.
              <>
                <button type="button" class="b p" onClick={() => onOverlap('parallel')}><Icon name="play" />parallel</button>
                <button type="button" class="b" onClick={() => onOverlap('hold')}><Icon name="stop" />hold</button>
              </>
            ) : (
              <>
                {options.map((o, i) => (
                  <button key={i} type="button" class={i === 0 ? 'b p' : 'b'} onClick={() => onAnswer(m, o)}>
                    <Icon name="check" />{o}
                  </button>
                ))}
                <button type="button" class="b g" onClick={() => onReply(m)}><Icon name="reply" />reply</button>
                {author && bound && (
                  <button type="button" class="b g" aria-label={`open ${bound.key}, the brainstorm on this question`} onClick={() => onOpenChannel?.(bound.id)}>in {bound.key}</button>
                )}
                {author && !bound && onBrainstorm && (
                  <button type="button" class="b g" onClick={() => onBrainstorm(m)}><Icon name="proposal" />brainstorm</button>
                )}
              </>
            )}
          </div>
        </div>
      ) : (
        <>
          <div class="body">{author ? <Mentions text={m.text} personas={personas} onOpen={onOpenPersona} /> : m.text}</div>
          {fields}
          {toYou && <div class="mono outcome">answered</div>}
        </>
      )}
    </li>
  );
}
