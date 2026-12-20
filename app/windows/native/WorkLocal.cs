using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows;
using System.Xml;
using System.Xml.Linq;
using Microsoft.Win32;
using Windows.Data.Pdf;
using Windows.Storage.Streams;

namespace ChonkyFish;

internal sealed partial class Workspace
{
    private readonly HashSet<string> selectedFiles = new(StringComparer.OrdinalIgnoreCase);

    private static string CheckedPath(string path)
    {
        if (!Path.IsPathFullyQualified(path) || path[1] != ':' || path[2..].Contains(':') ||
            Path.GetFullPath(path) != path || path.Any(char.IsControl) ||
            new DriveInfo(Path.GetPathRoot(path)!).DriveType != DriveType.Fixed) throw new IOException();
        for (var p = path; p != null; p = Path.GetDirectoryName(p))
            if (File.GetAttributes(p).HasFlag(FileAttributes.ReparsePoint)) throw new IOException();
        return path;
    }

    private void RememberSelection(string path) => selectedFiles.Add(CheckedPath(path));

    private string LocalFile(JsonElement input, bool includeProjects)
    {
        var uri = new Uri(input.GetProperty("href").GetString()!, UriKind.Absolute);
        if (!uri.IsFile || uri.Host.Length != 0 || uri.IsUnc) throw new IOException();
        var path = Path.TrimEndingDirectorySeparator(uri.LocalPath);
        var uploads = Path.Join(home, limits.GetProperty("attachments").GetString()!);
        var relative = Path.GetRelativePath(uploads, path).Split(Path.DirectorySeparatorChar);
        if (grants.Contains("work.attachments") && relative.Length == 2 && Regex.IsMatch(relative[0], "^[0-9a-f]{64}$"))
            return CheckedPath(path);
        var roots = includeProjects ? selectedFiles.Concat(terminalRoots.Values) : selectedFiles;
        if (!roots.Any(p => path.Equals(p, StringComparison.OrdinalIgnoreCase) ||
            path.StartsWith(p + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))) throw new IOException();
        return CheckedPath(path);
    }

    private async Task LocalRequest(string requestId, JsonElement input)
    {
        try
        {
            var op = input.GetProperty("action").GetString();
            bool files = grants.Contains("work.files"), details = grants.Contains("work.details");
            bool interactive = !smoke && IsActive && CanPrompt;
            object data = true;
            switch (op)
            {
                case "external" when interactive && (grants.Contains("work.browser") || details):
                    var uri = new Uri(input.GetProperty("url").GetString()!, UriKind.Absolute);
                    if (uri.Scheme is not ("https" or "http") || uri.Host.Length == 0 || uri.UserInfo.Length != 0)
                        throw new IOException();
                    Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true })?.Dispose();
                    break;
                case "openEditor" when interactive && details:
                    var cwd = CheckedPath(terminalRoots[input.GetProperty("cwd").GetString()!]);
                    var id = input.GetProperty("id").GetString();
                    if (id == "explorer") OpenExplorer(cwd, false);
                    else if (id == "powershell")
                        Process.Start(new ProcessStartInfo(Path.Join(Environment.SystemDirectory, limits.GetProperty("shell").GetString()!)) {
                            WorkingDirectory = cwd, Arguments = "-NoProfile -NoLogo", UseShellExecute = true })?.Dispose();
                    else throw new IOException();
                    break;
                case "reveal" when interactive && files:
                    OpenExplorer(LocalFile(input, true), true);
                    break;
                case "choose" when interactive && files:
                    string? chosen = null;
                    if (input.GetProperty("folder").GetBoolean())
                    {
                        var folder = new OpenFolderDialog();
                        if (folder.ShowDialog(Window.GetWindow(this)) == true) chosen = folder.FolderName;
                    }
                    else
                    {
                        var file = new OpenFileDialog();
                        if (file.ShowDialog(Window.GetWindow(this)) == true) chosen = file.FileName;
                    }
                    if (chosen != null) RememberSelection(chosen);
                    data = chosen == null ? "" : new Uri(chosen).AbsoluteUri;
                    break;
                case "selected" when files:
                    var path = LocalFile(input, false);
                    data = await Task.Run(() => PreviewSelected(path, input.GetProperty("page").GetInt32()));
                    break;
                case "document" when files:
                    var source = input.GetProperty("data").GetString()!;
                    if (source.Length > limits.GetProperty("maxResponseBytes").GetInt32()) throw new IOException();
                    var match = Regex.Match(source, @"^data:document/(pdf|docx|pptx|xlsx);base64,");
                    if (!match.Success) throw new IOException();
                    var content = Convert.FromBase64String(source[match.Length..]);
                    data = await Task.Run(() => Document(content, match.Groups[1].Value, input.GetProperty("page").GetInt32()));
                    break;
                default: throw new IOException();
            }
            Reply(new { requestId, ok = true, data });
        }
        catch (Exception)
        {
            Reply(new { requestId, ok = false, error = "无法打开此项，请检查格式、大小、路径和访问权限。" });
        }
    }

    private static void OpenExplorer(string path, bool select)
    {
        var info = new ProcessStartInfo(Path.Join(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe"));
        if (select) info.ArgumentList.Add("/select,");
        info.ArgumentList.Add(path);
        Process.Start(info)?.Dispose();
    }

    private async Task<object> PreviewSelected(string path, int page)
    {
        if (Directory.Exists(path))
        {
            var entries = new DirectoryInfo(path).EnumerateFileSystemInfos()
                .Where(f => (f.Attributes & (FileAttributes.Hidden | FileAttributes.System | FileAttributes.ReparsePoint)) == 0)
                .Take(limits.GetProperty("maxEntries").GetInt32())
                .Select(f => new { name = f.Name, directory = f is DirectoryInfo }).ToArray();
            return new { kind = "directory", entries };
        }
        using var file = File.OpenRead(path);
        CheckedPath(path);
        if (file.Length > limits.GetProperty("maxImageBytes").GetInt32()) throw new IOException();
        var bytes = new byte[file.Length];
        file.ReadExactly(bytes);
        var ext = Path.GetExtension(path).ToLowerInvariant().TrimStart('.');
        if (ext is "pdf" or "docx" or "pptx" or "xlsx") return await Document(bytes, ext, page);
        string? mime = ext switch {
            "jpg" or "jpeg" => "image/jpeg", "png" or "gif" or "webp" => "image/" + ext,
            "mp4" or "webm" => "video/" + ext, "mp3" => "audio/mpeg", "m4a" => "audio/mp4",
            "wav" or "ogg" => "audio/" + ext, _ => null,
        };
        if (mime != null) return new { kind = mime.Split('/')[0], data = $"data:{mime};base64,{Convert.ToBase64String(bytes)}" };
        if (bytes.Length > limits.GetProperty("maxFileBytes").GetInt32() || bytes.Contains((byte)0)) throw new IOException();
        return new { kind = "text", text = new UTF8Encoding(false,true).GetString(bytes) };
    }

    private async Task SmokeDocuments()
    {
        using var doc = new MemoryStream();
        using (var zip = new ZipArchive(doc, ZipArchiveMode.Create, true))
        using (var body = new StreamWriter(zip.CreateEntry("word/document.xml").Open()))
            body.Write("<doc><t>示例内容</t></doc>");
        var text = JsonSerializer.SerializeToElement(await Document(doc.ToArray(), "docx", 1));
        if (text.GetProperty("text").GetString()?.Trim() != "示例内容") throw new InvalidDataException();
        using var stream = await Browser.PrintToPdfStreamAsync(Browser.Environment.CreatePrintSettings());
        using var pdf = new MemoryStream();
        await stream.CopyToAsync(pdf);
        var page = JsonSerializer.SerializeToElement(await Document(pdf.ToArray(), "pdf", 1));
        if (page.GetProperty("pages").GetInt32() < 1 || !page.GetProperty("data").GetString()!.StartsWith("data:image/png;base64,iVBOR"))
            throw new InvalidDataException();
        Console.WriteLine("Office extraction and PDF page rendering OK");
    }

    private async Task<object> Document(byte[] bytes, string type, int page)
    {
        if (type != "pdf")
        {
            // Extract only text nodes. Never load relationships, macros or external entities.
            using var zip = new ZipArchive(new MemoryStream(bytes), ZipArchiveMode.Read);
            var output = new StringBuilder();
            var budget = limits.GetProperty("maxImageBytes").GetInt32();
            var settings = new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = budget };
            foreach (var entry in zip.Entries.Where(e => Regex.IsMatch(e.FullName,
                @"^(word/document|ppt/slides/slide\d+|xl/sharedStrings|xl/worksheets/sheet\d+)\.xml$")))
            {
                if (entry.Length > budget) throw new IOException();
                budget -= (int)entry.Length;
                using var source = entry.Open();
                using var reader = XmlReader.Create(source,settings);
                foreach (var node in XDocument.Load(reader).Descendants().Where(n => n.Name.LocalName is "t" or "v" && !n.HasElements))
                {
                    output.AppendLine(node.Value);
                    if (output.Length > limits.GetProperty("maxFileBytes").GetInt32()) throw new IOException();
                }
            }
            if (output.Length == 0) throw new IOException();
            return new { kind = "text", text = output.ToString() };
        }
        using var input = new InMemoryRandomAccessStream();
        using (var writer = new DataWriter(input))
        {
            writer.WriteBytes(bytes);
            await writer.StoreAsync();
            writer.DetachStream();
        }
        input.Seek(0);
        var document = await PdfDocument.LoadFromStreamAsync(input);
        if (page < 1 || page > document.PageCount) throw new IOException();
        using var sheet = document.GetPage((uint)page - 1);
        using var image = new InMemoryRandomAccessStream();
        var scale = 1800 / Math.Max(sheet.Size.Width, sheet.Size.Height);
        await sheet.RenderToStreamAsync(image, new PdfPageRenderOptions {
            DestinationWidth = (uint)(sheet.Size.Width * scale), DestinationHeight = (uint)(sheet.Size.Height * scale) });
        if (image.Size > (ulong)limits.GetProperty("maxImageBytes").GetInt32()) throw new IOException();
        image.Seek(0);
        using var decoder = new DataReader(image);
        await decoder.LoadAsync((uint)image.Size);
        var png = new byte[image.Size];
        decoder.ReadBytes(png);
        return new { kind = "pdf", data = "data:image/png;base64," + Convert.ToBase64String(png), page, pages = document.PageCount };
    }
}
