using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;

namespace ChonkyFish;

internal sealed partial class Workspace
{
    private readonly Dictionary<string, PseudoTerminal> terminals = new();
    private readonly Dictionary<string, string> terminalRoots = new(StringComparer.OrdinalIgnoreCase);

    // Only the host state can introduce a working directory. The UI uses
    // slash-prefixed drive paths for Markdown and file references.
    private void UpdateTerminalRoots(JsonElement state)
    {
        terminalRoots.Clear();
        static bool Flag(JsonElement item, string key) =>
            item.TryGetProperty(key, out var value) && value.ValueKind == JsonValueKind.True;
        void Add(JsonElement item, string key)
        {
            if (item.TryGetProperty(key, out var value) && value.GetString() is string path &&
                Path.IsPathFullyQualified(path) && path[1] == ':')
                terminalRoots["/" + path.Replace('\\', '/')] = path;
        }
        foreach (var project in state.GetProperty("projects").EnumerateArray())
            if (!Flag(project, "unavailable")) Add(project, "path");
        foreach (var thread in state.GetProperty("threads").EnumerateArray())
            if (!Flag(thread, "worktreeUnavailable") && !Flag(thread, "worktreeCleaned")) Add(thread, "worktreePath");
    }

    private void CloseTerminals()
    {
        terminalRoots.Clear();
        foreach (var terminal in terminals.Values) terminal.Dispose();
        terminals.Clear();
    }

    private void TerminalRequest(string requestId, JsonElement input)
    {
        try
        {
            if (stopped || disconnected || shutdown != null) throw new InvalidOperationException();
            string action = input.GetProperty("action").GetString()!;
            if (action == "confirmClose")
            {
                int count = input.GetProperty("count").GetInt32();
                bool confirm = smoke || (CanPrompt && MessageBox.Show(Window.GetWindow(this),
                    $"关闭 {count} 个终端并结束其中运行的进程？", "大肥鱼", MessageBoxButton.YesNo,
                    MessageBoxImage.Question, MessageBoxResult.No) == MessageBoxResult.Yes && CanPrompt);
                Reply(new { requestId, ok = true, data = confirm });
                return;
            }
            string tab = input.GetProperty("tab").GetString()!;
            if (!Guid.TryParseExact(tab, "D", out _)) throw new InvalidDataException();
            int Size()
            {
                int cols = input.GetProperty("cols").GetInt32(), rows = input.GetProperty("rows").GetInt32();
                if (cols is < 1 or > short.MaxValue || rows is < 1 or > short.MaxValue) throw new InvalidDataException();
                return cols | (rows << 16);
            }
            switch (action)
            {
                case "open":
                    var config = limits.GetProperty("terminal");
                    if (terminals.Count >= config.GetProperty("maxSessions").GetInt32() || terminals.ContainsKey(tab) ||
                        !terminalRoots.TryGetValue(input.GetProperty("cwd").GetString()!, out var directory) ||
                        new DriveInfo(Path.GetPathRoot(directory)!).DriveType != DriveType.Fixed) throw new InvalidDataException();
                    for (var current = new DirectoryInfo(directory); current != null; current = current.Parent)
                        if (!current.Exists || current.Attributes.HasFlag(FileAttributes.ReparsePoint)) throw new InvalidDataException();
                    PseudoTerminal? session = null;
                    session = new PseudoTerminal(directory, Size(), config.GetProperty("pendingBytes").GetInt32(),
                        chunk => Dispatcher.InvokeAsync(() =>
                        {
                            if (!terminals.TryGetValue(tab, out var active) || active != session) return;
                            if (chunk.Length == 0) terminals.Remove(tab);
                            Reply(new { type = "terminalOutput", tab, chunk });
                        }).Task);
                    terminals.Add(tab, session);
                    break;
                case "write":
                    var encoding = input.GetProperty("binary").GetBoolean() ? Encoding.Latin1 : Encoding.UTF8;
                    if (!terminals[tab].Write(encoding.GetBytes(input.GetProperty("text").GetString()!))) throw new IOException();
                    break;
                case "resize":
                    terminals[tab].Resize(Size());
                    break;
                case "close":
                    if (terminals.Remove(tab, out var old)) old.Dispose();
                    break;
                default: throw new InvalidDataException();
            }
            Reply(new { requestId, ok = true });
        }
        catch (Exception error)
        {
            if (smoke && error is not InvalidDataException) Console.WriteLine(error);
            Reply(new { requestId, ok = false, error = "终端操作失败，请检查项目目录和运行状态。" });
        }
    }

    private async Task SmokeTerminal()
    {
        await Browser.ExecuteScriptAsync("""
            window.ptyOutput = ''
            window.ptyHandler = window.workTerminalOutput
            window.workTerminalOutput = (tab, chunk) => {
              window.ptyKey = tab
              window.ptyOutput += atob(chunk)
              ptyHandler(tab, chunk)
            }
            document.querySelector('#inspector [data-action=new]').click()
            """);
        await VerifyAsync("[...document.querySelectorAll('.win-inspector-menu button')].some(b=>b.textContent==='终端')");
        await Browser.ExecuteScriptAsync("[...document.querySelectorAll('.win-inspector-menu button')].find(b=>b.textContent==='终端').click()");
        await VerifyAsync("!!document.querySelector('.terminal-surface canvas') && !!window.ptyKey");
        using var child = Process.GetProcessById(terminals.Values.Single().ProcessId);
        await Browser.ExecuteScriptAsync("""
            window.ptyPort = window.webkit.messageHandlers.workTerminal
            ptyPort.postMessage({action:'open',tab:crypto.randomUUID(),cwd:'/C:/',cols:80,rows:24})
              .catch(() => window.invalidCwdBlocked = true)
            ptyPort.postMessage({action:'resize',tab:ptyKey,cols:85,rows:25})
              .then(() => ptyPort.postMessage({action:'write',tab:ptyKey,text:"Write-Output ('fish' + '-pty-ok')\r",binary:false}))
            """);
        await VerifyAsync("window.invalidCwdBlocked && ptyOutput.includes('fish-pty-ok')");
        await Browser.ExecuteScriptAsync("document.querySelector('.tab-close[aria-label^=\"关闭 终端\"]').click()");
        await VerifyAsync("!document.querySelector('.terminal-panel')");
        await child.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(5));
        if (terminals.Count != 0) throw new InvalidOperationException("终端未关闭");
        await Browser.ExecuteScriptAsync("window.workTerminalOutput = ptyHandler");
        Console.WriteLine("Windows ConPTY OK");
    }
}
