import { useEffect, useState } from 'react';
import { History, X } from 'lucide-react';

interface Entry { time: number; name: string }
const storageKey = 'gcut.web.downloads.v1';

function savedEntries(): Entry[] {
  try {
    const entries: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    if (Array.isArray(entries)) {
      return entries.filter((item) => item && typeof item.name === 'string' && typeof item.time === 'number').slice(0, 100);
    }
  } catch { /* Download history is optional in private browsing. */ }
  return [];
}

export function WebHistory() {
  const [entries, setEntries] = useState(savedEntries);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const record = (event: Event) => {
      const time = Date.now();
      const files = (event as CustomEvent<string[]>).detail;
      setEntries((old) => [...files.map((name) => ({ name, time })), ...old].slice(0, 100));
    };
    window.addEventListener('gcut-download', record);
    return () => window.removeEventListener('gcut-download', record);
  }, []);
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(entries)); } catch { /* Optional storage. */ }
  }, [entries]);
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [open]);
  return (
    <div className="web-history">
      <button aria-expanded={open} onClick={() => setOpen(!open)} title="查看本机下载记录"><History size={15} /><span>下载记录</span></button>
      {open && <section aria-label="下载记录" className="history-popover">
        <div className="history-head"><strong>本机下载记录</strong><button onClick={() => setOpen(false)} aria-label="关闭下载记录"><X size={14} /></button></div>
        {entries.length ? <><ul>{entries.map((entry, i) => <li key={i}><span>{entry.name}</span><time>{new Date(entry.time).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time></li>)}</ul><button onClick={() => setEntries([])}>清空记录</button></> : <p>下载过的文件名会显示在这里。</p>}
      </section>}
    </div>
  );
}
