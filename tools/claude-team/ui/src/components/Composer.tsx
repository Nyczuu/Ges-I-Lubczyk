import { useEffect, useRef, useState } from 'preact/hooks';
import { browserStore, loadDraft, saveDraft } from '../drafts.ts';
import { Icon } from './icons.tsx';

interface Props {
  placeholder: string;
  /** Ticket channels: who a message goes to, e.g. `to Ola · @name to address someone`. */
  hint?: string;
  /** Name of the author being replied to; shows the reply chip. */
  replyingTo?: string;
  onCancelReply?: () => void;
  onSend: (text: string) => Promise<void>;
  /** Where the unsent text is kept (a channel, or a channel and a candidate tab), so switching away does not lose it. */
  draftKey?: string;
}

export function Composer({ placeholder, hint, replyingTo, onCancelReply, onSend, draftKey }: Props) {
  const [text, setTextState] = useState(() => loadDraft(browserStore(), draftKey));
  const setText = (v: string): void => {
    setTextState(v);
    saveDraft(browserStore(), draftKey, v);
  };
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);

  // Entering reply mode moves focus to the composer.
  useEffect(() => {
    if (replyingTo) input.current?.focus();
  }, [replyingTo]);

  const send = async (): Promise<void> => {
    if (busy || text.trim() === '') return;
    setBusy(true);
    try {
      await onSend(text);
      setText('');
    } catch {
      // The caller reports the error; the text stays so it can be resent.
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="cmp-wrap">
      {replyingTo && (
        <div class="chip mono">
          <Icon name="reply" />
          <span>replying to {replyingTo}</span>
          <button type="button" class="b g sm" aria-label="cancel reply (esc)" onClick={onCancelReply}>
            <Icon name="x" />esc
          </button>
        </div>
      )}
      <div class="cmp">
        {text === '' && <span class="caret" aria-hidden="true" />}
        <textarea
          ref={input}
          rows={1}
          aria-label={placeholder}
          placeholder={placeholder}
          value={text}
          onInput={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void send(); }
            if (e.key === 'Escape') {
              if (replyingTo && onCancelReply) onCancelReply();
              else e.currentTarget.blur();
            }
          }}
        />
        <span class="hint mono">
          {hint && <span class="to">{hint}</span>}
          <span aria-hidden="true"><kbd>enter</kbd> send <kbd>shift+enter</kbd> newline</span>
        </span>
      </div>
    </div>
  );
}
