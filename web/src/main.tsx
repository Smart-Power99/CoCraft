import "../shared/theme";
import "../shared/theme.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, errorText, type SavedThread, type Settings, type Skill, type Thread } from "./api";
import { Conversation } from "./Conversation";
import { SettingsDialog } from "./SettingsDialog";
import "./style.css";

function App() {
  const [threads, setThreads] = useState<Thread[]>([]);
  const [active, setActive] = useState<SavedThread>();
  const [skills, setSkills] = useState<Skill[]>([]);
  const [settings, setSettings] = useState<Settings>();
  const [editing, setEditing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [drawer, setDrawer] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const operation = useRef(false);
  useEffect(() => {
    if (drawer) dialog.current?.showModal();
    else dialog.current?.close();
  }, [drawer]);
  const refresh = useCallback(async () => {
    try { setThreads(await api<Thread[]>("/api/threads")); setError(""); }
    catch (failure) { setError(errorText(failure)); }
  }, []);
  async function load() {
    if (operation.current) return;
    operation.current = true;
    setLoading(true);
    setError("");
    try {
      const [history, modelSettings, available] = await Promise.all([
        api<Thread[]>("/api/threads"), api<Settings>("/api/settings"), api<Skill[]>("/api/skills"),
      ]);
      const first = history[0] || await api<Thread>("/api/threads", "POST", {});
      const detail = await api<SavedThread>("/api/threads/" + first.id);
      setThreads(history.length ? history : [first]);
      setSkills(available);
      setSettings(modelSettings);
      setActive(detail);
    } catch (failure) { setError(errorText(failure)); }
    finally { operation.current = false; setLoading(false); }
  }
  useEffect(() => { void load(); }, []);
  async function select(id?: string) {
    if (operation.current || running) return;
    setDrawer(false);
    if (id === active?.id && id) return;
    operation.current = true;
    setLoading(true);
    setError("");
    try {
      const next = id || (await api<Thread>("/api/threads", "POST", {})).id;
      const detail = await api<SavedThread>("/api/threads/" + next);
      setActive(detail);
      await refresh();
    } catch (failure) { setError(errorText(failure)); }
    finally { operation.current = false; setLoading(false); }
  }
  const title = threads.find(item => item.id === active?.id)?.title || active?.title || "新对话";
  const navigation = <>
    <div className="brand"><svg className="brand-mark" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m12 2 9 5v10l-9 5-9-5V7l9-5ZM3 7l9 5 9-5m-9 5v10" />
      </svg>CoCraft</div>
    <button className="new-thread" disabled={loading || running} onClick={() => void select()}><span aria-hidden="true">＋</span> 新对话</button>
    <h2 className="sidebar-heading">最近对话</h2>
    <nav aria-label="最近对话">{threads.map(item => <button key={item.id} className="history" aria-current={active?.id === item.id ? "page" : undefined}
      title={item.title} disabled={loading || running} onClick={() => void select(item.id)}>{item.title}</button>)}</nav>
    <button className="settings-button" disabled={!settings} onClick={() => { setDrawer(false); setEditing(true); }}>设置</button>
  </>;
  return <div className="app">
    <aside className="sidebar">{navigation}</aside>
    <dialog className="drawer sidebar" ref={dialog} aria-label="工作台导航" onCancel={() => setDrawer(false)} onClick={e => { if (e.target === e.currentTarget) setDrawer(false); }}>
      <div className="drawer-inner"><button className="drawer-close icon-button" onClick={() => setDrawer(false)} aria-label="关闭导航">×</button>{navigation}</div>
    </dialog>
    <main className="main">
      <header className="topbar">
        <button className="menu subtle" aria-label="打开对话列表" aria-expanded={drawer} onClick={() => setDrawer(true)}>对话列表</button>
        <h1 title={title}>{title}</h1>
        <span className="local">本机工作台</span>
      </header>
      {error && <div className="page-error" role="alert">{error}<button className="link" onClick={() => void load()}>重试</button></div>}
      {active && settings ? <Conversation key={active.id} thread={active} skills={skills}
        chatConfigured={Boolean(settings.chatModel)} imagesConfigured={Boolean(settings.imageModel)} onSettings={() => setEditing(true)} onActivity={setRunning} onSaved={refresh}/> :
        loading && <div className="empty" role="status">正在打开工作台…</div>}
    </main>
    {editing && settings && <SettingsDialog initial={settings} onClose={() => setEditing(false)}
      onSave={saved => { setSettings(saved); setEditing(false); }}/>}
  </div>;
}
createRoot(document.getElementById("root")!).render(<App/>);
