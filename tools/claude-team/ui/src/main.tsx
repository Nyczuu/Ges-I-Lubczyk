import { render } from 'preact';
import { useCallback, useEffect, useReducer, useRef, useState } from 'preact/hooks';
import { api, ApiError, connect, setUnauthorizedHandler } from './api.ts';
import { initialState, reduce } from './state.ts';
import { AgreementCard, type Decision } from './components/AgreementCard.tsx';
import { ChannelList } from './components/ChannelList.tsx';
import { Chat } from './components/Chat.tsx';
import { Profile } from './components/Profile.tsx';
import { Rail, type View } from './components/Rail.tsx';
import './theme.css';

function App() {
  const [s, dispatch] = useReducer(reduce, undefined, initialState);
  const [view, setView] = useState<View>('chats');
  const [chatId, setChatId] = useState('');
  const [profileId, setProfileId] = useState('');
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const filterRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const personas = await api.personas();
      const [lists, pending, accepted] = await Promise.all([
        Promise.all(personas.map((p) => api.messages(p.channel))),
        api.pending(),
        Promise.all(personas.map((p) => api.accepted(p.id))),
      ]);
      const messages = Object.fromEntries(personas.map((p, i) => [p.channel, lists[i]]));
      dispatch({ type: 'loaded', personas, messages, pending, accepted: accepted.flat() });
      setError('');
    } catch (e) {
      setError(`could not load: ${(e as Error).message}`);
    }
  }, []);

  // Every (re)connect refetches, so events missed while disconnected are not lost.
  useEffect(() => {
    setUnauthorizedHandler(() => setStale(true));
    return connect((e) => dispatch(e), () => void load(), () => setStale(true));
  }, [load]);

  // Default selections once personas are known.
  useEffect(() => {
    const first = s.personas[0]?.id ?? '';
    if (!chatId && first) setChatId(first);
    if (!profileId && first) setProfileId(first);
  }, [s.personas, chatId, profileId]);

  const chat = s.personas.find((p) => p.id === chatId);
  const profile = s.personas.find((p) => p.id === profileId);
  const openChannel = view === 'chats' && chat ? chat.channel : '';

  useEffect(() => {
    if (openChannel !== s.open) dispatch({ type: 'open', channel: openChannel });
  }, [openChannel, s.open]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (view === 'inbox') setView('chats');
        // The list renders on the next frame when coming from the inbox.
        requestAnimationFrame(() => filterRef.current?.focus());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [view]);

  const decide = useCallback(async (id: string, decision: Decision) => {
    try {
      // The WS `agreement` event updates state; nothing to apply here.
      await api.decide(id, decision);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        dispatch({ type: 'pending', pending: await api.pending() });
      } else {
        setError(`could not save the decision: ${(e as Error).message}`);
      }
    }
  }, []);

  const send = useCallback(async (text: string) => {
    if (!chat) return;
    try {
      await api.send(chat.channel, text);
      setError('');
    } catch (e) {
      setError(`could not send: ${(e as Error).message}`);
      throw e;
    }
  }, [chat]);

  const nameOf = (id: string): string => s.personas.find((p) => p.id === id)?.name ?? id;

  return (
    <div class="app">
      <Rail view={view} waiting={s.pending.length > 0} onView={setView} />
      {view !== 'inbox' && (
        <ChannelList
          heading={view === 'team' ? 'team' : 'people'}
          personas={s.personas}
          status={s.status}
          unread={s.unread}
          selected={view === 'team' ? profileId : chatId}
          onSelect={(p) => (view === 'team' ? setProfileId(p.id) : setChatId(p.id))}
          filterRef={filterRef}
        />
      )}
      {view === 'inbox' && (
        <main class="chat inbox" aria-label="inbox">
          <header class="hd"><h1>inbox</h1><span class="sub">waiting on you</span></header>
          <div class="feed">
            {s.pending.length === 0 && <p class="empty">nothing waits on you.</p>}
            <ol class="col" aria-live="polite">
              {s.pending.map((a) => (
                <li key={a.id}>
                  <AgreementCard agreement={a} fallbackRule={a.rule} source={`${nameOf(a.persona)} · ${a.channel}`} onDecide={decide} />
                </li>
              ))}
            </ol>
          </div>
        </main>
      )}
      {view === 'chats' && chat && (
        <Chat
          persona={chat}
          personas={s.personas}
          messages={s.messages[chat.channel] ?? []}
          status={s.status[chat.id]}
          activity={s.activity[chat.channel]}
          agreements={s.agreements}
          onDecide={decide}
          onSend={send}
        />
      )}
      {view === 'team' && profile && (
        <Profile
          persona={profile}
          agreements={Object.values(s.agreements).filter((a) => a.persona === profile.id && a.status === 'accepted')}
        />
      )}
      {stale
        ? <div class="toast" role="alert">server restarted — reload the page</div>
        : error && <div class="toast" role="alert">{error}</div>}
    </div>
  );
}

render(<App />, document.getElementById('app')!);
