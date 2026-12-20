import { execFile } from 'node:child_process'
import { extname, join } from 'node:path'
import { promisify } from 'node:util'
import { imageType } from '../../desktop/work/algorithms/media.js'
import { DESKTOP } from '../../../core/contracts/spec.js'

const limits = DESKTOP.work
const textFile = /(?:\.(?:txt|md|mdx|markdown|mmd|mermaid|rst|csv|tsv|log|json|jsonc|toml|yaml|yml|xml|html?|css|less|scss|svg|js|mjs|cjs|ts|tsx|jsx|vue|svelte|py|rs|go|java|kt|cs|cpp|cxx|cc|c|h|hpp|m|swift|sql|sh|ps1|rb|php|lua|dart|ini|properties|gradle|csproj|sln|xaml)|^(?:readme|license|makefile|dockerfile))$/i
const media = new Map(Object.entries({
  '.pdf': 'document/pdf', '.docx': 'document/docx', '.pptx': 'document/pptx', '.xlsx': 'document/xlsx',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4', '.webm': 'video/webm',
}))
// Leave room for the enclosing JSON response after base64 expansion.
const mediaBytes = Math.min(limits.maxImageBytes, Math.floor((limits.maxResponseBytes - limits.maxRequestBytes) / 4) * 3)
const sensitive = /^(?:node_modules|vendor|__pycache__|id_(?:rsa|dsa|ecdsa|ed25519))(?:[._-]|$)|(?:^|[._-])(?:credentials?|private[_-]?keys?|passwords?|secrets?|tokens?|auth|api[_-]?keys?|env|key|keystore|pfx|p12|pem|kdbx)(?:[._-]|$)/i
function safeName(name) {
  return typeof name === 'string' && name.length > 0 && name.isWellFormed() &&
    !/^[. ]|[. ]$|~[0-9]|[<>:"|?*\\/\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/.test(name) &&
    !/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(name) && !sensitive.test(name)
}

// Win32 handles pin all selected ancestors without delete-sharing. The leaf
// is read through the checked handle, never reopened by an untrusted path.
// PowerShell receives only constant code. Paths are data in a child-only env.
const helper = String.raw`
$ErrorActionPreference = 'Stop'
$r = ConvertFrom-Json -InputObject $env:CHONKYFISH_PREVIEW_REQUEST
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class ProjectPreview {
  [StructLayout(LayoutKind.Sequential)]
  struct Info {
    public FileAttributes Flags;
    public uint CreatedLo, CreatedHi, AccessLo, AccessHi, ModifiedLo, ModifiedHi, Volume;
    public uint BytesHi, BytesLo, Links, IndexHi, IndexLo;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr sa, uint mode, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool GetFileInformationByHandle(SafeFileHandle file, out Info info);
  static SafeFileHandle Open(string path, bool read, bool visible, out Info info) {
    // OPEN_EXISTING | FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT
    var handle = CreateFileW(path, read ? 0x80000000u : 0x80u, read ? 1u : 3u, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
    var denied = FileAttributes.ReparsePoint | FileAttributes.Device | FileAttributes.Offline;
    if (visible) denied |= FileAttributes.Hidden | FileAttributes.System;
    if (handle.IsInvalid || !GetFileInformationByHandle(handle, out info) || (info.Flags & denied) != 0 ||
        (!info.Flags.HasFlag(FileAttributes.Directory) && info.Links != 1)) {
      handle.Dispose();
      throw new IOException();
    }
    return handle;
  }
  public static object View(string root, string relative, bool read, ulong device, ulong inode, int bytes, int count) {
    var path = Path.GetPathRoot(root);
    if (new DriveInfo(path).DriveType != DriveType.Fixed) throw new IOException();
    var locks = new Stack<SafeFileHandle>();
    Info info;
    try {
      foreach (var name in root.Substring(path.Length).Split(Path.DirectorySeparatorChar)) {
        path = Path.Combine(path, name);
        locks.Push(Open(path, false, path == root, out info));
        if (!info.Flags.HasFlag(FileAttributes.Directory)) throw new IOException();
        if (path == root && (info.Volume != device || (((ulong)info.IndexHi << 32) | info.IndexLo) != inode)) throw new IOException();
      }
      if (path != root || locks.Count == 0) throw new IOException();
      if (relative.Length != 0) {
        var parts = relative.Split('/');
        for (var i = 0; i < parts.Length; i++) {
          path = Path.Combine(path, parts[i]);
          bool file = read && i == parts.Length - 1;
          locks.Push(Open(path, file, true, out info));
          if (info.Flags.HasFlag(FileAttributes.Directory) == file) throw new IOException();
          if (!file) continue;
          if (info.BytesHi != 0 || info.BytesLo > bytes) throw new IOException();
          using (var stream = new FileStream(locks.Peek(), FileAccess.Read))
          using (var reader = new BinaryReader(stream)) {
            var data = reader.ReadBytes(bytes + 1);
            if (data.Length != info.BytesLo) throw new IOException();
            return Convert.ToBase64String(data);
          }
        }
      }
      if (read) throw new IOException();
      var entries = new List<object>();
      foreach (var child in Directory.EnumerateFileSystemEntries(path)) {
        if (--count < 0) throw new IOException();
        try {
          using (Open(child, false, true, out info)) {
            bool dir = info.Flags.HasFlag(FileAttributes.Directory);
            if (dir || (info.BytesHi == 0 && info.BytesLo <= bytes))
              entries.Add(new { name = Path.GetFileName(child), directory = dir, size = info.BytesLo });
          }
        } catch (IOException) { }
      }
      return entries;
    } finally { while (locks.Count != 0) locks.Pop().Dispose(); }
  }
}
'@
$value = [ProjectPreview]::View($r.root, $r.path, $r.read, $r.device, $r.inode, $r.bytes, $r.count)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::Write((ConvertTo-Json -InputObject $value -Compress -Depth 3))
`

export async function preview(project, path, read) {
  const mime = typeof path === 'string' && media.get(extname(path).toLowerCase())
  if (process.platform !== 'win32' || typeof path !== 'string' || read && !path ||
      project.path.length + path.length + 1 > limits.maxPathChars ||
      (path && !path.split('/').every(safeName)) || (read && !mime && !textFile.test(path.split('/').at(-1)))) throw new Error()
  const { SystemRoot, TEMP, TMP } = process.env
  if (!/^[A-Za-z]:[\\/]/.test(SystemRoot)) throw new Error()
  const system = join(SystemRoot, 'System32')
  const ps = join(system, 'WindowsPowerShell', 'v1.0')
  const input = { root: project.path, device: project.device, inode: project.inode, path, read,
    bytes: read && !mime ? limits.maxFileBytes : mediaBytes, count: limits.maxEntries }
  const { stdout } = await promisify(execFile)(join(ps, 'powershell.exe'),
    ['-NoProfile', '-NoLogo', '-NonInteractive', '-Command', helper], {
      windowsHide: true, cwd: system, timeout: limits.fileHelperTimeoutMs, maxBuffer: limits.maxResponseBytes,
      env: { SystemRoot, TEMP, TMP, PATH: system, PSModulePath: join(ps, 'Modules'),
        CHONKYFISH_PREVIEW_REQUEST: JSON.stringify(input) },
    })
  const data = JSON.parse(stdout)
  if (read) {
    const bytes = Buffer.from(data, 'base64')
    if (mime) {
      const kind = mime.split('/')[0]
      if (!bytes.length || (kind === 'image' && imageType(bytes) !== mime)) throw new Error()
      return { kind, data: 'data:' + mime + ';base64,' + data }
    }
    const text = new TextDecoder('utf8', { fatal: true }).decode(bytes)
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text)) throw new Error()
    return { text }
  }
  if (!Array.isArray(data) || data.length > limits.maxEntries) throw new Error()
  const entries = data.filter(item => safeName(item?.name) && (item.directory === true ||
      media.has(extname(item.name).toLowerCase()) || (item.size <= limits.maxFileBytes && textFile.test(item.name))))
    .map(({ name, directory }) => ({ name, directory }))
    .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, 'zh-CN'))
  return { entries }
}
