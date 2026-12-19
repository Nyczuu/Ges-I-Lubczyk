import { Icon, type IconName } from './icons.tsx';

export type View = 'inbox' | 'chats' | 'board' | 'health' | 'team' | 'runs' | 'settings';

interface Props {
  view: View;
  waiting: boolean;
  onView: (v: View) => void;
}

const LATER = 'coming in a later slice';

function RailButton({ icon, label, on, dot, onClick }: { icon: IconName; label: string; on?: boolean; dot?: boolean; onClick?: () => void }) {
  const disabled = !onClick;
  return (
    <button
      type="button"
      class={`ic${on ? ' on' : ''}`}
      aria-label={label}
      aria-current={on ? 'page' : undefined}
      aria-disabled={disabled ? 'true' : undefined}
      title={disabled ? LATER : label}
      onClick={disabled ? undefined : onClick}
    >
      <Icon name={icon} />
      {dot && <span class="dot" aria-hidden="true" />}
    </button>
  );
}

export function Rail({ view, waiting, onView }: Props) {
  return (
    <nav class="rail" aria-label="main">
      <div class="logo" aria-hidden="true"><Icon name="logo" /></div>
      <RailButton icon="inbox" label={waiting ? 'inbox, waiting on you' : 'inbox'} on={view === 'inbox'} dot={waiting} onClick={() => onView('inbox')} />
      <RailButton icon="chat" label="chats" on={view === 'chats'} onClick={() => onView('chats')} />
      <RailButton icon="board" label="board" on={view === 'board'} onClick={() => onView('board')} />
      <RailButton icon="pulse" label="team health (g h)" on={view === 'health'} onClick={() => onView('health')} />
      <RailButton icon="team" label="team" on={view === 'team'} onClick={() => onView('team')} />
      <div class="rail-end">
        <RailButton icon="gear" label="settings" on={view === 'settings'} onClick={() => onView('settings')} />
      </div>
    </nav>
  );
}
