import { useState } from 'preact/hooks';

interface Props {
  placeholder: string;
  onSend: (text: string) => Promise<void>;
}

export function Composer({ placeholder, onSend }: Props) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);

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
    <div class="cmp">
      {text === '' && <span class="caret" aria-hidden="true" />}
      <textarea
        rows={1}
        aria-label={placeholder}
        placeholder={placeholder}
        value={text}
        onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void send(); }
          if (e.key === 'Escape') e.currentTarget.blur();
        }}
      />
      <span class="hint mono" aria-hidden="true">
        <kbd>enter</kbd> send <kbd>shift+enter</kbd> newline
      </span>
    </div>
  );
}
