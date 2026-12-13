import type { DirLike, FileLike } from './scan';

/** A linked folder (File System Access handle) seen through the scanner's DirLike interface. */
export function dirFromHandle(handle: FileSystemDirectoryHandle): DirLike {
  return {
    kind: 'directory',
    name: handle.name,
    async *entries() {
      for await (const [name, child] of handle.entries()) {
        if (child.kind === 'directory') yield [name, dirFromHandle(child as FileSystemDirectoryHandle)] as [string, DirLike];
        else {
          const f = child as FileSystemFileHandle;
          yield [name, { kind: 'file', name, getFile: () => f.getFile() }] as [string, FileLike];
        }
      }
    },
  };
}

/**
 * Files from `<input type=file webkitdirectory>` (every browser, including where Chrome's folder picker
 * is missing). Each File carries `webkitRelativePath` = "Picked folder/sub/song.mp3"; the top folder
 * name is dropped so fileKeys match those of a linked folder ("sub/song.mp3").
 */
export function dirFromFiles(files: readonly File[]): DirLike {
  type Node = { dirs: Map<string, Node>; files: Map<string, File> };
  const root: Node = { dirs: new Map(), files: new Map() };
  let rootName = 'Music';
  for (const file of files) {
    const parts = (file.webkitRelativePath || file.name).split('/');
    if (parts.length > 1) rootName = parts[0];
    const inner = parts.length > 1 ? parts.slice(1) : parts;
    let node = root;
    for (const seg of inner.slice(0, -1)) {
      let next = node.dirs.get(seg);
      if (!next) node.dirs.set(seg, (next = { dirs: new Map(), files: new Map() }));
      node = next;
    }
    node.files.set(inner[inner.length - 1], file);
  }
  const toDir = (name: string, node: Node): DirLike => ({
    kind: 'directory',
    name,
    async *entries() {
      for (const [n, child] of node.dirs) yield [n, toDir(n, child)] as [string, DirLike];
      for (const [n, f] of node.files) yield [n, { kind: 'file', name: n, getFile: async () => f }] as [string, FileLike];
    },
  });
  return toDir(rootName, root);
}
