export interface WebDownloadFile {
  name: string;
  blob: Blob;
}

export type WebSaveDestination =
  | { kind: 'download' }
  | { kind: 'links' }
  | { kind: 'folder'; directory: FileSystemDirectoryHandle };

type PickerWindow = Window & {
  showDirectoryPicker?: (options: { mode: 'readwrite'; id: string }) => Promise<FileSystemDirectoryHandle>;
};

export function canPickWebFolder(): boolean {
  return window.isSecureContext && typeof (window as PickerWindow).showDirectoryPicker === 'function';
}

// The picker must be called by the initiating click, before encoding or any dynamic import.
export async function prepareWebDestination(isBatch: boolean): Promise<WebSaveDestination> {
  if (!isBatch) return { kind: 'download' };
  const browser = window as PickerWindow;
  if (!canPickWebFolder() || !browser.showDirectoryPicker) return { kind: 'links' };
  try {
    const directory = await browser.showDirectoryPicker({ mode: 'readwrite', id: 'gcut-exports' });
    return { kind: 'folder', directory };
  } catch (error) {
    // Embedding policies can prevent the picker even when the API is exposed.
    if (error instanceof DOMException && error.name === 'SecurityError') return { kind: 'links' };
    if (error instanceof DOMException && error.name === 'NotAllowedError') {
      throw new Error('未获得所选文件夹的写入权限。请重新选择可写入的文件夹。');
    }
    throw error;
  }
}

function recordSaved(name: string) {
  window.dispatchEvent(new CustomEvent('gcut-download', { detail: [name] }));
}

export function downloadWebFile({ name, blob }: WebDownloadFile): void {
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  recordSaved(name);
  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function safeName(name: string): string {
  const clean = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').trim();
  if (!clean) return 'GCut';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(clean)) return '_' + clean;
  return clean;
}

function numberedName(name: string, index: number, isFile: boolean): string {
  // Keep space for the extension and suffix on filesystems with a 255-byte limit.
  const dot = isFile ? name.lastIndexOf('.') : -1;
  const extension = dot > 0 ? name.slice(dot) : '';
  const suffix = (index === 1 ? '' : ' (' + index + ')') + extension;
  const encoder = new TextEncoder();
  let length = encoder.encode(suffix).length;
  let stem = '';
  for (const char of (dot > 0 ? name.slice(0, dot) : name)) {
    length += encoder.encode(char).length;
    if (length > 250) break;
    stem += char;
  }
  return (stem || 'GCut') + suffix;
}

async function nextName(parent: FileSystemDirectoryHandle, base: string, isFile: boolean): Promise<string> {
  for (let index = 1; ; index++) {
    const name = numberedName(base, index, isFile);
    try {
      // A directory with the same name also counts as occupied.
      await parent.getFileHandle(name);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') return name;
      if (!(error instanceof DOMException && error.name === 'TypeMismatchError')) throw error;
    }
  }
}

async function makeFolder(parent: FileSystemDirectoryHandle, base: string): Promise<FileSystemDirectoryHandle> {
  const allocate = async () => parent.getDirectoryHandle(await nextName(parent, base, false), { create: true });
  // Prevent two GCut tabs from choosing the same unused name simultaneously.
  return navigator.locks ? navigator.locks.request('gcut-allocate-export-folder', allocate) : allocate();
}

export class WebFileBatch {
  private folder: FileSystemDirectoryHandle | null = null;
  private pending: WebDownloadFile[] = [];
  private readonly pendingNames = new Set<string>();
  private saved = 0;
  private readonly folderName: string;

  constructor(private destination: WebSaveDestination, folderName: string) {
    this.folderName = safeName(folderName);
  }

  async add(file: WebDownloadFile): Promise<string> {
    const base = safeName(file.name);
    if (this.destination.kind === 'links') {
      let index = 1;
      let name = numberedName(base, index, true);
      while (this.pendingNames.has(name)) name = numberedName(base, ++index, true);
      this.pendingNames.add(name);
      this.pending.push({ name, blob: file.blob });
      return name;
    }
    if (this.destination.kind === 'download') {
      const name = numberedName(base, 1, true);
      downloadWebFile({ name, blob: file.blob });
      return name;
    }

    try {
      this.folder ??= await makeFolder(this.destination.directory, this.folderName);
      const name = await nextName(this.folder, base, true);
      const handle = await this.folder.getFileHandle(name, { create: true });
      try {
        const stream = await handle.createWritable();
        try {
          await stream.write(file.blob);
          await stream.close();
        } catch (error) {
          await stream.abort().catch(() => {});
          throw error;
        }
      } catch (error) {
        // This entry was created for this attempt, never for an existing document.
        await this.folder.removeEntry(name).catch(() => {});
        throw error;
      }
      this.saved++;
      recordSaved(name);
      return name;
    } catch (error) {
      const location = this.folder ? '“' + this.folder.name + '”' : '所选位置';
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(location + '已保存 ' + this.saved + ' 个文件。写入“' + base + '”失败。' + detail);
    }
  }

  finish(partial = false): void {
    if (this.pending.length) {
      window.dispatchEvent(new CustomEvent('gcut-download-links', {
        detail: { files: this.pending, folderName: this.folderName }
      }));
      this.pending = [];
    }
    if (this.folder) {
      window.dispatchEvent(new CustomEvent('gcut-folder-saved', {
        detail: { folderName: this.folder.name, count: this.saved, partial }
      }));
    }
  }
}

export async function downloadWebFiles(files: WebDownloadFile[], folderName: string, destination?: WebSaveDestination): Promise<void> {
  if (!files.length) return;
  const batch = new WebFileBatch(destination ?? await prepareWebDestination(files.length > 1), folderName);
  let complete = false;
  try {
    for (const file of files) await batch.add(file);
    complete = true;
  } finally {
    batch.finish(!complete);
  }
}
