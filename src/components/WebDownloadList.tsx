import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { downloadWebFile, type WebDownloadFile } from '../lib/webDownload';

interface Batch {
  folderName: string;
  files: WebDownloadFile[];
}

export function WebDownloadList() {
  const [batches, setBatches] = useState<Batch[]>([]);
  const [requested, setRequested] = useState<Set<WebDownloadFile>>(new Set());

  useEffect(() => {
    const addBatch = (event: Event) => {
      const batch = (event as CustomEvent<Batch>).detail;
      setBatches((current) => [...current, batch]);
    };
    window.addEventListener('gcut-download-links', addBatch);
    return () => window.removeEventListener('gcut-download-links', addBatch);
  }, []);

  if (!batches.length) return null;

  const download = (file: WebDownloadFile) => {
    downloadWebFile(file);
    setRequested((old) => new Set(old).add(file));
  };

  return (
    <section className="download-list" aria-label="逐个下载文件">
      <div className="download-list-header">
        <div><strong>逐个下载文件</strong><p>当前浏览器无法写入所选文件夹。点文件名即可下载。</p></div>
        <button onClick={() => { setBatches([]); setRequested(new Set()); }}>清除列表</button>
      </div>
      <div className="download-batches">
        {batches.map((batch, index) => (
          <div key={index}>
            <h3>{batch.folderName}</h3>
            <ul>{batch.files.map((file, i) => (
              <li key={i}>
                <button onClick={() => download(file)} aria-label={`下载 ${file.name}`}>
                  <Download size={13} /><span>{file.name}</span>
                </button>
                {requested.has(file) && <small>已发起下载</small>}
              </li>
            ))}</ul>
          </div>
        ))}
      </div>
    </section>
  );
}
