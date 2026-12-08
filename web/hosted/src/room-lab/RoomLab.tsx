import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PanelResizeHandle } from '../components/PanelResizeHandle';
import { Preview } from './Preview';
import { adopt, head, id, seed, share, type Member, type Snapshot } from './model';
import '../../../shared/theme';
import '../../../shared/theme.css';
import '../styles/tokens.css';
import '../styles/layout.css';
import './room.css';

type Mode = '房间' | '专注' | '欣赏';
type Panel = '世界' | '创作' | '聊天';
const empty = new URLSearchParams(location.search).has('empty');
const storageKey = `cocraft:room-lab:v1:${empty ? 'empty' : 'river'}`;
function destination(room: ReturnType<typeof seed>, drafts: Snapshot[] = []) {
  const key = location.hash.slice(1) || (empty ? 'world' : 'first-0');
  if (key === 'private') {
    const draft = drafts.find(v => v.id === history.state?.draft);
    return draft ? { focus: draft.id, notice: '' } : { focus: 'world', notice: '此私人草稿在当前视图不可用' };
  }
  if (key === 'world' || key === 'live' || room.versions.some(v => v.id === key)) return { focus: key, notice: '' };
  return { focus: 'world', notice: '当前浏览器中没有这个版本' };
}
function address(key: string, replace = false, draft?: string) {
  if (location.hash === `#${key}` && history.state?.draft === draft) return;
  if (replace) history.replaceState({ draft }, '', `#${key}`);
  else history.pushState({ draft }, '', `#${key}`);
}
function initialView() {
  return { focus: empty ? 'world' : 'first-0', mode: '房间' as Mode, panel: '世界' as Panel,
    left: true, right: true, prompt: '', message: '', drafts: [] as Snapshot[], notice: '' };
}
function RoomLab() {
  const [room, setRoom] = useState<ReturnType<typeof seed>>(() => {
    const saved = sessionStorage.getItem(storageKey);
    return saved ? JSON.parse(saved) : seed(empty);
  });
  useEffect(() => { sessionStorage.setItem(storageKey, JSON.stringify(room)); }, [room]);
  const [member, setMember] = useState<Member>('林舟');
  const [views, setViews] = useState(() => ({ 林舟: { ...initialView(), ...destination(room) }, 乔一: initialView() }));
  const historyDialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const me = views[member];
  function update(values: Partial<typeof me>) {
    setViews(all => ({ ...all, [member]: { ...all[member], ...values } }));
  }
  useEffect(() => {
    const restore = () => {
      setViews(all => ({ ...all, [member]: { ...all[member], ...destination(room, all[member].drafts), panel: '世界' } }));
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [room, member]);
  function switchMember(next: Member) {
    const view = views[next];
    const draft = view.drafts.find(d => d.id === view.focus);
    address(draft ? 'private' : view.focus, true, draft?.id);
    setMember(next);
  }
  const find = (key: string) => room.versions.find(v => v.id === key);
  const draft = me.drafts.find(v => v.id === me.focus);
  const item = draft ?? find(me.focus);
  const lineage = item ? room.history[item.work] ?? [] : [];
  const version = (v: Snapshot) => {
    const n = room.history[v.work]?.indexOf(v.id) ?? -1;
    return n < 0 ? '候选' : `V${n + 1}`;
  };
  const current = item ? head(room, item.work) : null;
  const stale = Boolean(item && item.base !== current && (draft || version(item) === '候选'));
  function open(focus: string) {
    const privateFocus = me.drafts.some(d => d.id === focus);
    address(privateFocus ? 'private' : focus, false, privateFocus ? focus : undefined);
    update({ focus, panel: '世界', notice: '', ...(privateFocus ? { mode: '专注', left: true, right: false } as const : {}) });
  }
  function mode(m: Mode) {
    const target = m === '专注' ? (me.drafts.at(-1)?.id ?? me.focus) : draft ? (head(room, draft.work) ?? 'world') : me.focus;
    open(target);
    update({ mode: m, left: m !== '欣赏', right: m !== '专注' });
  }
  function start(source?: Snapshot) {
    const d: Snapshot = { id: id(), work: source?.work ?? id(), base: source && version(source) === '候选' ? source.base : source?.id ?? null,
      source: source?.id ?? null, author: member, piece: source?.piece ?? { kind: '手记', title: '新手记', notes: [] } };
    address('private', false, d.id);
    update({ focus: d.id, drafts: [...me.drafts, d], panel: '创作', mode: '专注', left: true, right: false, notice: '' });
    requestAnimationFrame(() => input.current?.focus());
  }
  function generate() {
    const text = me.prompt.trim();
    if (!text) return;
    const next: Snapshot = { id: draft?.id ?? id(), author: member, work: draft?.work ?? id(), base: draft?.base ?? null, source: draft?.source ?? null,
      piece: draft ? { ...draft.piece, title: draft.piece.notes.length || draft.base ? draft.piece.title : text.slice(0, 20), notes: [...draft.piece.notes, text] }
        : { kind: '手记', title: text.slice(0, 20), notes: [text] } };
    address('private', false, next.id);
    update({ drafts: [...me.drafts.filter(d => d !== draft), next], focus: next.id, prompt: '', panel: '世界', mode: '专注', left: true, right: false, notice: '' });
  }
  function publish(v: Snapshot) {
    setRoom(r => share(r, v));
    address(v.id);
    update({ focus: v.id, drafts: me.drafts.filter(d => d !== v), mode: '房间', right: true, panel: '世界', notice: '已分享到房间聊天' });
  }
  const works = Object.values(room.history).map(ids => find(ids[ids.length - 1])!);
  return <div className="lab" data-mode={me.mode} data-panel={me.panel}>
    <header className="room-bar"><strong>CoCraft</strong><span className="room-name">河岸散步</span><small>房间原型</small>
      <select title="切换模拟成员" aria-label="模拟成员" value={member} onChange={e => switchMember(e.target.value as Member)}><option value="林舟">林舟 · 房主</option><option value="乔一">乔一 · 成员</option></select>
    </header>
    <div key={member} className="panes" data-left={me.left} data-right={me.right}>
      <aside id="workspace" className="pane workspace"><h2>我的工作区</h2><small>仅自己可见</small>
        <div className="entries">{me.drafts.map(d => <button key={d.id} aria-pressed={draft === d} onClick={() => open(d.id)}>{d.piece.title}<small>私人草稿</small></button>)}</div>
        <form onSubmit={e => { e.preventDefault(); generate(); }}><label htmlFor="idea">{draft ? '修改草稿' : '新建草稿'}</label><textarea id="idea" ref={input} placeholder="写下你的想法…" value={me.prompt} onChange={e => update({ prompt: e.target.value })}/><button className="primary" disabled={!me.prompt.trim()}>生成草稿</button></form>
      </aside>
      <PanelResizeHandle label="调整工作区宽度" controls="workspace" axis="x" sizeProperty="--left" />
      <main className="stage"><div className="stage-tools"><button aria-pressed={me.focus === 'world'} onClick={() => open('world')}>作品集 · {works.length}</button>
        <button aria-pressed={me.focus === 'live'} onClick={() => open('live')}>现场</button>
        <select aria-label="布局模式" value={me.mode} onChange={e => mode(e.target.value as Mode)}>{['房间','专注','欣赏'].map(m => <option key={m}>{m}</option>)}</select></div>
        {item ? <><div className="item-head"><small>{draft ? '私人草稿' : version(item)} · {item.author}{item.source && find(item.source) && ` · 基于 ${version(find(item.source)!)}`}</small><h1>{item.piece.title}</h1></div>
          <div className="preview"><Preview piece={item.piece}/></div>
          {stale && <p role="status">共同版本已更新，这份{draft ? '草稿' : '候选'}仍保留原内容。 <button onClick={() => start(find(current!))}>从共同版本新建草稿</button></p>}
          <div className="actions">{draft ? <button className="primary" onClick={() => publish(draft)}>分享为候选</button> : <>
            <button className="primary" onClick={() => start(item)}>在此基础上创作</button>
            {version(item) === '候选' && member === '林舟' && <button disabled={stale} onClick={() => { setRoom(r => adopt(r, item.id, member)); update({ notice: '已采用为共同版本' }); }}>采用为共同版本</button>}
          </>}<button onClick={() => historyDialog.current?.showModal()}>版本历史</button></div></>
        : me.focus === 'live' ? <><h1>现场</h1><p>暂时没有成员共享现场。</p><button onClick={() => open('world')}>查看作品集</button></>
        : <><h1>作品集</h1>{works.length === 0 && <p>房间里还没有共同作品。</p>}<div className="entries">{works.map(v => <button key={v.id} onClick={() => open(v.id)}>{v.piece.title}<small>{v.piece.kind} · {version(v)}</small></button>)}</div><button className="primary" onClick={() => start()}>创作新作品</button></>}
        <p className="notice" role="status">{me.notice}</p>
        <div className="folds"><button aria-expanded={me.left} aria-controls="workspace" onClick={() => update({ left: !me.left })}>{me.left ? '收起' : '展开'}工作区</button><button aria-expanded={me.right} aria-controls="discussion" onClick={() => update({ right: !me.right })}>{me.right ? '收起' : '展开'}聊天</button></div>
      </main>
      <PanelResizeHandle label="调整聊天宽度" controls="discussion" axis="x" sizeProperty="--right" fromEnd />
      <aside className="pane discussion" id="discussion"><h2>房间聊天</h2><div className="chat-log">{room.chat.map((msg,i) => <article key={i}><small>{msg.author}</small><p>{msg.text}</p>{msg.version && <button onClick={() => open(msg.version!)}>{find(msg.version)!.piece.title} · {version(find(msg.version)!)}</button>}</article>)}</div>
        <form onSubmit={e => { e.preventDefault(); const text = me.message.trim(); if (text) { setRoom(r => ({ ...r, chat: [...r.chat, { author: member, text }] })); update({ message: '' }); } }}><label htmlFor="chat">发到房间</label><textarea id="chat" placeholder="说点什么…" value={me.message} onChange={e => update({ message: e.target.value })}/><button disabled={!me.message.trim()}>发送</button></form>
      </aside>
    </div>
    <nav aria-label="房间分区">{(['世界','创作','聊天'] as const).map(p => <button key={p} aria-pressed={me.panel === p} onClick={() => update({ panel: p })}>{p}</button>)}</nav>
    <dialog ref={historyDialog} aria-labelledby="history-title"><form method="dialog"><button autoFocus>关闭</button></form><h2 id="history-title">版本历史</h2>{!lineage.length && <p>尚无共同版本</p>}<div className="entries">{[...lineage].reverse().map(k => <button key={k} onClick={() => { open(k); historyDialog.current?.close(); }}>{version(find(k)!)} · {find(k)!.author}</button>)}</div></dialog>
  </div>;
}
createRoot(document.getElementById('root')!).render(<RoomLab/>);
