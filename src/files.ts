// Opening and saving files. Chrome and Edge let the app write to the file the user picks; other browsers
// put a copy in the Downloads folder instead.
export interface FileHandle {
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(data: Blob | string): Promise<void>; close(): Promise<void> }>;
  /** Chrome and Edge only */
  remove?(): Promise<void>;
}
interface Kind { description: string; accept: Record<string, string[]> }
type Picker = (options: { types: Kind[]; suggestedName?: string }) => Promise<FileHandle>;
const pickers = window as unknown as { showOpenFilePicker?: (options: { types: Kind[]; multiple?: boolean }) => Promise<FileHandle[]>; showSaveFilePicker?: Picker };

export const canPick = () => !!pickers.showOpenFilePicker && !!pickers.showSaveFilePicker;

/** null when the user closes the window without picking */
async function picked<T>(ask: Promise<T>): Promise<T | null> {
  try {
    return await ask;
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return null;
    throw e;
  }
}

const kind = (description: string, ...endings: string[]): Kind => ({ description, accept: { 'application/octet-stream': endings } });

export const pickOpen = async (description: string, ...endings: string[]) => (await picked(pickers.showOpenFilePicker!({ types: [kind(description, ...endings)], multiple: true }))) ?? [];

export const pickSave = (description: string, name: string) => picked(pickers.showSaveFilePicker!({ suggestedName: name, types: [kind(description, name.slice(name.lastIndexOf('.')))] }));

export async function write(handle: FileHandle, data: Blob | string) {
  const to = await handle.createWritable();
  await to.write(data);
  await to.close();
}

export function download(name: string, data: Blob | string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([data]));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

/** A name that Windows takes as a file name. */
export const fileName = (name: string, ending: string) => `${name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/[. ]+$/, '') || 'house'}${ending}`;
