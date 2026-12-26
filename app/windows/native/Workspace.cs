using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Channels;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Microsoft.Win32;

namespace ChonkyFish;

internal sealed partial class Workspace : Grid, IDisposable
{
    private const string Domain = "workspace.chonkyfish.invalid";
    private const string Page = "https://" + Domain + "/index.html";
    private readonly WebView2 view = new();
    private readonly string home;
    private readonly string[] grants;
    private readonly Action companion;
    private readonly WorkbenchBrowser? browser;
    private readonly bool smoke;
    private readonly Appearance? appearance;
    private readonly Welcome? welcome;
    private Exception? pageError;
    private readonly HashSet<string> starting = new();
    public bool IsActive => IsVisible && Window.GetWindow(this)?.IsActive == true;
    private readonly JsonElement limits;
    private readonly string webData;
    private readonly int timeout;
    private readonly TaskCompletionSource ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private TaskCompletionSource<bool>? flushed;
    private NativeProcess? worker;
    private Channel<string>? outgoing;
    private Task writer = Task.CompletedTask;
    private Task? shutdown;
    private bool stopped, disconnected, navigating, running;
    private string locale = "zh-CN";
    private string? memoryResetRequest;
    public event Action<string>? Notice;
    public event Action<string>? LocaleChanged;
    public event Action? PageReady;
    private CoreWebView2 Browser => view.CoreWebView2;

    public void RefreshLocale()
    {
        if (stopped || disconnected) return;
        outgoing?.Writer.TryWrite(JsonSerializer.Serialize(new { type = "snapshot", requestId = "locale-" + Guid.NewGuid().ToString("N") }));
    }

    public Workspace(string home, string[] activated, string companionOrigin, Action companion, bool smoke, Appearance? appearance, Welcome? welcome = null)
    {
        this.home = home;
        this.companion = companion;
        this.smoke = smoke;
        this.appearance = appearance;
        this.welcome = welcome;
        IsVisibleChanged += OnSpeechVisibilityChanged;
        // Program.CreateWorkspace supplies only active work plugins from the host catalog.
        grants = activated.Distinct().ToArray();
        if (!new[] { "work.workspace", "work.visual", "work.inspector" }.All(grants.Contains))
            throw new InvalidOperationException("工作台尚未启用。");
        var config = JsonSerializer.Deserialize<JsonElement>(File.ReadAllText(Path.Join(AppContext.BaseDirectory, "shell.json")));
        limits = config.GetProperty("work");
        webData = Path.Join(home, config.GetProperty("workWebDataDir").GetString()!);
        timeout = config.GetProperty("shutdownTimeoutMs").GetInt32();
        if (grants.Contains("work.mcp") || grants.Contains("work.cua")) connections = CreateSettingsClient(companionOrigin);
        Children.Add(view);
        if (grants.Contains("work.browser"))
            browser = new WorkbenchBrowser(this, home, companionOrigin, Reply, grants.Contains("work.browser.automation"));
        Loaded += OnLoaded;
    }

    public void FocusPage() => view.Focus();

    private async void OnLoaded(object sender, RoutedEventArgs args)
    {
        Loaded -= OnLoaded;
        try { await StartAsync(); }
        catch (Exception error) { Fail(error); }
    }

    public void Dispose()
    {
        stopped = true;
        CancelBrowserRequests();
        EndSpeech();
        CloseTerminals();
        visuals.Clear();
        connections?.Dispose();
        browser?.Dispose();
        outgoing?.Writer.TryComplete();
        worker?.Dispose();
        view.Dispose();
    }

    public bool ConfirmStop() => (!running && starting.Count == 0) || disconnected || smoke ||
        MessageBox.Show(Window.GetWindow(this), "还有工作任务正在运行。退出将停止任务并保留草稿，继续吗？",
            "大肥鱼", MessageBoxButton.YesNo, MessageBoxImage.Question, MessageBoxResult.No) == MessageBoxResult.Yes;

    private async Task StartAsync()
    {
        if (new DirectoryInfo(webData).LinkTarget != null) throw new IOException("工作台浏览器目录不可用。");
        var env = await Appearance.Environment(webData, "https://" + Domain, appearance, VisualScheme);
        if (stopped) return;
        await view.EnsureCoreWebView2Async(env);
        if (smoke) Program.TrackBrowser(env);
        if (stopped) return;
        Browser.Settings.AreHostObjectsAllowed = false;
        Browser.Settings.AreDevToolsEnabled = false;
        Browser.Settings.AreBrowserAcceleratorKeysEnabled = false;
        Browser.Settings.AreDefaultContextMenusEnabled = false;
        Browser.Settings.IsPasswordAutosaveEnabled = false;
        Browser.Settings.IsGeneralAutofillEnabled = false;
        Browser.Settings.IsStatusBarEnabled = false;
        Browser.SetVirtualHostNameToFolderMapping(Domain, Path.Join(AppContext.BaseDirectory, "resources/app/windows/ui"),
            CoreWebView2HostResourceAccessKind.Deny);
        Browser.NavigationStarting += (_, e) =>
        {
            e.Cancel = navigating || e.Uri != Page;
            if (!e.Cancel) navigating = true;
        };
        RegisterVisuals(env);
        if (appearance != null) await appearance.Attach(view, env, new[] { Page });
        if (welcome != null) await welcome.Attach(view, new[] { Page }, "work");
        Browser.NewWindowRequested += (_, e) => e.Handled = true;
        Browser.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
        Browser.DownloadStarting += (_, e) => e.Cancel = true;
        Browser.NavigationCompleted += (_, e) =>
        {
            if (!e.IsSuccess && !stopped && Browser.Source != Page) Fail(new IOException("工作台资源加载失败。"));
            else if (e.IsSuccess && Browser.Source == Page) PageReady?.Invoke();
        };
        var setup = JsonSerializer.Serialize(new { grants, smoke });
        await Browser.AddScriptToExecuteOnDocumentCreatedAsync(
            $"if (window === top && location.href === '{Page}') window.windowsWorkbench = {setup};");
        if (stopped) return;
        Browser.WebMessageReceived += Receive;
        StartWorker();
        Browser.Navigate(Page);
    }

    private void StartWorker()
    {
        var previous = worker;
        worker = null;
        outgoing?.Writer.TryComplete();
        previous?.Dispose();
        disconnected = false;
        CancelBrowserRequests();
        starting.Clear();
        running = false;
        worker = new NativeProcess(home, "app/windows/work/host.js",
            new()
            {
                ["CHONKYFISH_WORK_PLUGINS"] = string.Join(',', grants),
                ["CHONKYFISH_SYSTEM_LOCALE"] = Environment.GetEnvironmentVariable("CHONKYFISH_SYSTEM_LOCALE")
                    ?? System.Globalization.CultureInfo.CurrentUICulture.Name,
                ["GITHUB_TOKEN"] = grants.Contains("work.tasks") ? Environment.GetEnvironmentVariable("GITHUB_TOKEN") ?? "" : "",
            });
        outgoing = Channel.CreateUnbounded<string>(new UnboundedChannelOptions
        {
            SingleReader = true, SingleWriter = true, AllowSynchronousContinuations = false
        });
        writer = WriteToWorkerAsync(worker, outgoing.Reader);
        _ = PumpAsync(worker);
    }

    private void Fail(Exception error)
    {
        if (stopped || disconnected) return;
        disconnected = true;
        EndSpeech();
        CloseTerminals();
        CancelBrowserRequests();
        ready.TrySetException(error);
        if (smoke && !ready.Task.IsCompletedSuccessfully) { Console.WriteLine("Workspace connection lost: " + error.GetType().Name); return; }
        if (view.CoreWebView2?.Source == Page)
            Browser.PostWebMessageAsJson("{\"type\":\"disconnected\"}");
        else
        {
            Dispatcher.InvokeAsync(companion);
            MessageBox.Show("工作台启动失败，请重新打开大肥鱼。", "大肥鱼");
        }
    }

    private async Task PumpAsync(NativeProcess child)
    {
        try
        {
            var output = child.Process.StandardOutput;
            while (await output.ReadLineAsync() is string line)
            {
                if (stopped || child != worker) return;
                if (Encoding.UTF8.GetByteCount(line) > limits.GetProperty("maxResponseBytes").GetInt32())
                    throw new InvalidDataException();
                if (grants.Contains("work.notice") && line.Length <= limits.GetProperty("maxNoticeBytes").GetInt32())
                {
                    using var evt = JsonDocument.Parse(line);
                    var root = evt.RootElement;
                    if (root.TryGetProperty("v", out var version) && version.GetInt32() == 1
                        && root.EnumerateObject().Count() == 2 && root.TryGetProperty("kind", out var kind))
                    {
                        if (!IsActive && kind.GetString() is "completed" or "failed" or "needs_attention")
                            Notice?.Invoke(kind.GetString()!);
                        continue;
                    }
                }
                if (line.StartsWith("{\"type\":\"browserCancel\",", StringComparison.Ordinal))
                {
                    var key = JsonSerializer.Deserialize<JsonElement>(line).GetProperty("id").GetString()!;
                    if (targets.Remove(key, out var pending)) pending.TrySetCanceled();
                    continue;
                }
                if (line.StartsWith("{\"type\":\"browser\",", StringComparison.Ordinal))
                {
                    // Only the worker can initiate a command. A web message can
                    // resolve its presentation, never provide a command.
                    _ = ForwardBrowserCommand(child, JsonSerializer.Deserialize<JsonElement>(line));
                    continue;
                }
                if (running || starting.Count != 0 || line.Contains("\"resolvedLocale\":", StringComparison.Ordinal) ||
                    ((grants.Contains("work.terminal") || grants.Contains("work.details") || grants.Contains("work.files")) && line.Contains("\"state\":", StringComparison.Ordinal)))
                {
                    using var doc = JsonDocument.Parse(line);
                    if (doc.RootElement.TryGetProperty("requestId", out var id) && id.GetString() is string key) starting.Remove(key);
                    if (doc.RootElement.TryGetProperty("state", out var state))
                    {
                        if (state.TryGetProperty("resolvedLocale", out var loc) && loc.GetString() is string resolved &&
                            resolved is "zh-CN" or "en")
                        {
                            locale = resolved;
                            LocaleChanged?.Invoke(resolved);
                        }
                        UpdateTerminalRoots(state);
                        running = state.GetProperty("threads").EnumerateArray().Any(t =>
                            t.GetProperty("status").GetString() is "starting" or "running" or "waiting" or "cancelling");
                    }
                }
                if (Browser.Source == Page) Browser.PostWebMessageAsJson(line);
            }
            if (child == worker && shutdown == null) Fail(new EndOfStreamException());
        }
        catch (Exception error) { if (child == worker) Fail(error); }
    }

    private void Reply(object message)
    {
        if (!stopped && Browser.Source == Page)
            Browser.PostWebMessageAsJson(JsonSerializer.Serialize(message));
    }

    private static bool ValidMemoryFile(JsonElement value, int maxPathChars)
    {
        if (value.ValueKind != JsonValueKind.String) return false;
        string? path = value.GetString();
        if (path is null || path.Length > maxPathChars || !path.EndsWith(".md", StringComparison.Ordinal)) return false;
        string stem = path[..^3];
        if (stem.Length == 0 || stem.StartsWith("/", StringComparison.Ordinal) ||
            stem.EndsWith("/", StringComparison.Ordinal) || stem.Contains("//", StringComparison.Ordinal)) return false;
        foreach (char character in stem)
        {
            if (!(character is >= 'a' and <= 'z' or >= 'A' and <= 'Z' or >= '0' and <= '9' or '_' or '-' or '/')) return false;
        }
        return true;
    }

    private static bool ValidMemoriesRequest(JsonElement message, int maxPathChars)
    {
        if (message.ValueKind != JsonValueKind.Object || message.EnumerateObject().Count() != 3 ||
            !message.TryGetProperty("input", out var input) || input.ValueKind != JsonValueKind.Object ||
            !input.TryGetProperty("action", out var actionValue) || actionValue.ValueKind != JsonValueKind.String)
            return false;
        string? action = actionValue.GetString();
        if (action is "status" or "runNow" or "reset") return input.EnumerateObject().Count() == 1;
        if (action == "readFile") return input.EnumerateObject().Count() == 2 &&
            input.TryGetProperty("path", out var path) && ValidMemoryFile(path, maxPathChars);
        if (action != "setSettings") return false;
        int count = input.EnumerateObject().Count();
        if (count is < 2 or > 3) return false;
        bool hasSetting = false;
        foreach (var property in input.EnumerateObject())
        {
            if (property.Name == "action") continue;
            if (property.Name is not ("useMemories" or "generateMemories") ||
                property.Value.ValueKind is not (JsonValueKind.True or JsonValueKind.False)) return false;
            hasSetting = true;
        }
        return hasSetting;
    }

    private static bool ValidAgentRolesRequest(JsonElement message)
    {
        if (message.ValueKind != JsonValueKind.Object || message.EnumerateObject().Count() != 3 ||
            !message.TryGetProperty("input", out var input) || input.ValueKind != JsonValueKind.Object ||
            !input.TryGetProperty("action", out var actionValue) || actionValue.ValueKind != JsonValueKind.String) return false;
        string? action = actionValue.GetString();
        int count = input.EnumerateObject().Count();
        if (action is "read" or "reset") return count == 1;
        if (action == "delete") return count == 2 && input.TryGetProperty("id", out var id) && ValidRoleId(id);
        if (action != "save" || count != 2 || !input.TryGetProperty("role", out var role) || role.ValueKind != JsonValueKind.Object) return false;
        var allowed = new HashSet<string>(StringComparer.Ordinal) { "id", "title", "providerId", "model", "effort", "whenToUse" };
        if (role.EnumerateObject().Any(property => !allowed.Contains(property.Name)) || role.EnumerateObject().Count() != 6) return false;
        bool Text(string name, int max, bool required = false) => role.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String &&
            value.GetString()!.Length <= max && (!required || value.GetString()!.Length > 0);
        if (!role.TryGetProperty("id", out var roleId) || !ValidRoleId(roleId) || !Text("title", 240, true) ||
            !Text("providerId", 128) || !Text("model", 512) || !Text("effort", 32) || !Text("whenToUse", 500)) return false;
        string provider = role.GetProperty("providerId").GetString()!;
        return provider.Length == 0 || System.Text.RegularExpressions.Regex.IsMatch(provider, @"\A[a-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?\z");
    }

    private static bool ValidRoleId(JsonElement value) => value.ValueKind == JsonValueKind.String &&
        System.Text.RegularExpressions.Regex.IsMatch(value.GetString()!, @"\A[a-z0-9][a-z0-9_-]{0,31}\z");

    private static bool ValidStorageRequest(JsonElement message)
    {
        if (message.ValueKind != JsonValueKind.Object || message.EnumerateObject().Count() != 3 ||
            !message.TryGetProperty("input", out var input) || input.ValueKind != JsonValueKind.Object ||
            !input.TryGetProperty("action", out var actionEl) || actionEl.ValueKind != JsonValueKind.String)
            return false;
        string? action = actionEl.GetString();
        int count = input.EnumerateObject().Count();
        if (action is "status" or "cancel" or "clearCache") return count == 1;
        if (action == "scan")
        {
            if (count == 1) return true;
            return count == 2 && input.TryGetProperty("force", out var forceEl) &&
                forceEl.ValueKind is JsonValueKind.True or JsonValueKind.False;
        }
        return false;
    }

    private static bool ValidTasksRequest(JsonElement message)
    {
        if (message.ValueKind != JsonValueKind.Object || message.EnumerateObject().Count() != 3 ||
            !message.TryGetProperty("input", out var input) || input.ValueKind != JsonValueKind.Object ||
            !input.TryGetProperty("action", out var actionValue) || actionValue.ValueKind != JsonValueKind.String) return false;
        string? action = actionValue.GetString();
        return (action is "list" or "read" or "detect" or "environment" or "installGh" or "openGhDownload" or "testConnection" or "configure" or "login" or "sync" or "create" or
            "dispatch" or "retry" or "retryComment" or "cancel" or "comment" or "approve") && input.EnumerateObject().Count() is >= 1 and <= 12;
    }

    private static bool ValidThreadMemoryMode(JsonElement message)
    {
        if (message.ValueKind != JsonValueKind.Object || message.EnumerateObject().Count() != 4 ||
            !message.TryGetProperty("threadId", out var id) || id.ValueKind != JsonValueKind.String ||
            !Guid.TryParseExact(id.GetString(), "D", out var parsed) ||
            parsed.ToString("D").ToLowerInvariant() != id.GetString() ||
            !message.TryGetProperty("mode", out var mode) || mode.ValueKind != JsonValueKind.String)
            return false;
        return mode.GetString() is "enabled" or "disabled";
    }

    private string L(string zh, string en) => locale == "en" ? en : zh;

    private void ConfirmMemoryReset(string requestId, string json)
    {
        NativeProcess? child = worker;
        if (memoryResetRequest != null || !CanPrompt || child == null || !grants.Contains("work.memories"))
        {
            Reply(new { requestId, ok = false, cancelled = true });
            return;
        }
        memoryResetRequest = requestId;
        try
        {
            bool confirmed = !smoke && MessageBox.Show(Window.GetWindow(this),
                L("这会清空工作台记忆提炼记录与 MEMORY.md，将子智能体分工恢复为预置默认。原始会话记录会保留。",
                  "This clears workbench memory extractions and MEMORY.md and restores preset subagent roles. Original conversation history is preserved."),
                L("重置全部工作台记忆？", "Reset all Workbench memories?"),
                MessageBoxButton.YesNo, MessageBoxImage.Warning, MessageBoxResult.No) == MessageBoxResult.Yes;
            bool current = confirmed && memoryResetRequest == requestId && child == worker && CanPrompt &&
                grants.Contains("work.memories");
            if (!current)
            {
                Reply(new { requestId, ok = false, cancelled = true });
                return;
            }
            var message = JsonNode.Parse(json)?.AsObject() ?? throw new JsonException();
            message["nativeConfirmedReset"] = true;
            Write(message.ToJsonString());
        }
        catch (Exception error) when (error is JsonException or InvalidOperationException)
        {
            Reply(new { requestId, ok = false, cancelled = true });
        }
        finally { memoryResetRequest = null; }
    }

    private void Receive(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (stopped || e.Source != Page || Browser.Source != Page) return;
        try
        {
            string json = e.WebMessageAsJson;
            if (json.Contains('\n') || json.Contains('\r')) return;
            var msg = JsonSerializer.Deserialize<JsonElement>(json);
            var type = msg.GetProperty("type").GetString();
            if (type == "appearance") return;
            if (type == "browserTarget")
            {
                if (msg.TryGetProperty("id", out var id) && id.GetString() is string key &&
                    targets.TryGetValue(key, out var target)) target.TrySetResult(msg.GetProperty("state"));
                return;
            }
            if (type == "openCompanion") { Dispatcher.InvokeAsync(companion); return; }
            if (type == "loaded") { ready.TrySetResult(); return; }
            if (type == "pageError" && smoke)
            {
                var error = new InvalidDataException("工作台脚本异常 " + msg.GetProperty("message").GetString());
                pageError = error;
                Console.WriteLine(error.Message);
                ready.TrySetException(error);
                return;
            }
            if (type is "flushed" or "flushFailed") { flushed?.TrySetResult(type == "flushed"); return; }
            var requestId = msg.GetProperty("requestId").GetString();
            if (string.IsNullOrEmpty(requestId) || requestId.Length > limits.GetProperty("maxRequestIdChars").GetInt32()
                || requestId.Any(c => !char.IsAsciiLetterOrDigit(c) && c is not ('-' or '_' or ':' or '.'))) return;
            if ((type == "memories" && !ValidMemoriesRequest(msg, limits.GetProperty("maxPathChars").GetInt32())) ||
                (type == "agentRoles" && !ValidAgentRolesRequest(msg)) ||
                (type == "setThreadMemoryMode" && !ValidThreadMemoryMode(msg)))
            {
                Reply(new { requestId, ok = false, error = type == "agentRoles" ? "子智能体分工请求无效。" : "工作台记忆请求无效。" });
                return;
            }
            if (type == "storage" && !ValidStorageRequest(msg))
            {
                Reply(new { requestId, ok = false, error = "存储空间请求无效。" });
                return;
            }
            if (type == "tasks" && !ValidTasksRequest(msg))
            {
                Reply(new { requestId, ok = false, error = "任务请求无效。" });
                return;
            }
            if (type == "dictation" && grants.Contains("work.dictation"))
            {
                Dispatcher.InvokeAsync(() => Dictate(requestId, msg.GetProperty("input")));
                return;
            }
            if (type == "terminal" && grants.Contains("work.terminal"))
            {
                var input = msg.GetProperty("input");
                Dispatcher.InvokeAsync(() => TerminalRequest(requestId, input));
                return;
            }
            if (type == "attachment" && grants.Contains("work.attachments"))
            {
                var input = msg.GetProperty("input");
                Dispatcher.InvokeAsync(() => HandleAttachment(requestId, input));
                return;
            }
            if (type is "mcp" or "cua" && connections != null && grants.Contains("work." + type))
            {
                _ = RequestConnectionAsync(type, requestId, msg.GetProperty("input"));
                return;
            }
            if (type == "local" && (grants.Contains("work.files") || grants.Contains("work.details") || grants.Contains("work.browser")))
            {
                Dispatcher.InvokeAsync(() => LocalRequest(requestId, msg.GetProperty("input")));
                return;
            }
            if (type == "visual" && grants.Contains("work.visual"))
            {
                VisualRequest(requestId, msg.GetProperty("input"));
                return;
            }
            if (Encoding.UTF8.GetByteCount(json) > limits.GetProperty("maxRequestBytes").GetInt32())
            {
                Reply(new { requestId, ok = false, error = "请求过大，请缩短内容后重试。" });
                return;
            }
            // A manual reconnect only fetches current state. Never replay a
            // pending turn, provider change or destructive action.
            if (disconnected && type == "snapshot" && shutdown == null)
            {
                try { StartWorker(); }
                catch (Exception error) { Fail(error); return; }
            }
            if (disconnected || worker == null) return;
            if (type == "chooseProject")
            {
                Dispatcher.InvokeAsync(() => PickFolder(requestId));
                return;
            }
            if (type == "browser" && browser != null)
            {
                _ = browser.HandleAsync(msg.Clone());
                return;
            }
            bool allowed = type switch
            {
                "quickDecision" => grants.Contains("work.browser.automation") && shutdown == null && msg.TryGetProperty("action", out var op) &&
                    op.ValueKind == JsonValueKind.String && (op.GetString() == "status" || CanPrompt),
                "startTurn" or "followUp" or "retryTurn" => shutdown == null && limits.GetProperty("providers").EnumerateArray().Any(p => grants.Contains(p.GetString())),
                "stopBackground" => grants.Contains("work.background"),
                "memories" => msg.GetProperty("input").GetProperty("action").GetString() == "status" || grants.Contains("work.memories"),
                "agentRoles" => msg.GetProperty("input").GetProperty("action").GetString() == "read" || CanPrompt,
                "storage" => shutdown == null && (msg.GetProperty("input").GetProperty("action").GetString() != "clearCache" || CanPrompt),
                "setThreadMemoryMode" => grants.Contains("work.memories"),
                "setNotice" => grants.Contains("work.notice"),
                "issues" => grants.Contains("work.issues"),
                "tasks" => grants.Contains("work.tasks"),
                "suggestFiles" => grants.Contains("work.attachments"),
                "listFiles" or "readFile" => grants.Contains("work.files"),
                "loadRefs" or "listWorktrees" or "cleanWorktrees" or "setWorkspace" or "switchBranch" or "threadDetails" or "gitPreview" => grants.Contains("work.details"),
                _ => limits.GetProperty("commands").EnumerateArray().Any(item => item.ValueEquals(type)),
            };
            if (!allowed)
            {
                Reply(new { requestId, ok = false, error = "Windows 尚未启用此项能力。" });
                return;
            }
            if (type == "tasks")
            {
                string? action = msg.GetProperty("input").GetProperty("action").GetString();
                if (action is not ("list" or "read") && !CanPrompt)
                {
                    Reply(new { requestId, ok = false, error = "任务写入需要工作台处于前台。" });
                    return;
                }
            }
            if (type is "removeProject" or "deleteThread")
            {
                Dispatcher.InvokeAsync(() => ConfirmRemoval(type, requestId, json));
                return;
            }
            if (type == "memories" && msg.GetProperty("input").GetProperty("action").GetString() == "reset")
            {
                Dispatcher.InvokeAsync(() => ConfirmMemoryReset(requestId, json));
                return;
            }
            if (type is "startTurn" or "retryTurn" or "followUp") starting.Add(requestId);
            Write(json);
        }
        catch (Exception error) when (error is InvalidOperationException or JsonException or KeyNotFoundException)
        { if (smoke) Console.WriteLine(error); }
    }

    // Windows redirected pipes can block while the child drains a large
    // state update in the opposite direction. The dispatcher must remain
    // free to consume stdout. A single background writer preserves framing
    // and order, including chunked replies from several tabs at once.
    private async Task WriteToWorkerAsync(NativeProcess child, ChannelReader<string> messages)
    {
        try
        {
            await Task.Run(async () =>
            {
                var input = child.Process.StandardInput;
                await foreach (string line in messages.ReadAllAsync().ConfigureAwait(false))
                    input.WriteLine(line);
                input.Close();
            });
        }
        catch (Exception error) when (error is IOException or InvalidOperationException)
        {
            if (worker == child) Fail(error);
        }
    }

    private void Write(string json)
    {
        if (!stopped && !disconnected && outgoing?.Writer.TryWrite(json) != true)
            Fail(new IOException("工作进程输入已关闭。"));
    }

    private bool CanPrompt => !stopped && shutdown == null && !disconnected && IsVisible && Browser.Source == Page;

    private void ConfirmRemoval(string type, string requestId, string json)
    {
        var question = type == "removeProject" ? "移除此项目及其本地会话记录？项目目录会保留。" : "删除这条会话及其本地记录？";
        if (!smoke && CanPrompt && MessageBox.Show(Window.GetWindow(this), question, "大肥鱼",
            MessageBoxButton.YesNo, MessageBoxImage.Warning, MessageBoxResult.No) == MessageBoxResult.Yes && CanPrompt)
            Write(json);
        else Reply(new { requestId, ok = false, cancelled = true });
    }

    private void PickFolder(string requestId)
    {
        if (!CanPrompt) { Reply(new { requestId, ok = false, cancelled = true }); return; }
        string path;
        if (smoke)
        {
            // The smoke profile is disposable. Never select a real folder in this mode.
            path = Directory.CreateDirectory(Path.Join(home, "示例 项目")).FullName;
            File.WriteAllText(Path.Join(path, "示例.md"), "<script>throw 1</script>");
        }
        else
        {
            var picker = new OpenFolderDialog { Title = "选择工作项目", Multiselect = false };
            bool accepted = picker.ShowDialog(Window.GetWindow(this)) == true;
            if (!accepted || !CanPrompt)
            {
                Reply(new { requestId, ok = false, cancelled = true });
                return;
            }
            path = picker.FolderName;
        }
        Write(JsonSerializer.Serialize(new { type = "openProject", requestId, path }));
    }

    public Task ShutdownAsync()
    {
        if (shutdown?.IsFaulted == true) shutdown = null;
        return shutdown ??= StopAsync();
    }

    private async Task StopAsync()
    {
        await Task.Yield();
        if (ready.Task.IsCompletedSuccessfully && !disconnected && Browser.Source == Page)
        {
            flushed = new(TaskCreationOptions.RunContinuationsAsynchronously);
            Reply(new { type = "flush" });
            if (!await flushed.Task.WaitAsync(TimeSpan.FromMilliseconds(timeout)))
                throw new IOException("工作台草稿保存失败。");
        }
        stopped = true;
        if (worker == null) return;
        try
        {
            outgoing?.Writer.TryComplete();
            await writer.WaitAsync(TimeSpan.FromMilliseconds(timeout));
            await worker.Process.WaitForExitAsync().WaitAsync(TimeSpan.FromMilliseconds(timeout));
        }
        catch (Exception error) when (error is TimeoutException or IOException or InvalidOperationException) { }
        finally { worker.Dispose(); worker = null; }
    }

    private async Task VerifyAsync(string condition)
    {
        for (int i = 0; i < 100; i++)
        {
            await Task.Delay(100);
            if (await Browser.ExecuteScriptAsync(condition) == "true") return;
        }
        var detail = await Browser.ExecuteScriptAsync("document.body.innerText.slice(0,1000)");
        throw new InvalidDataException("工作台检查失败 " + condition + detail);
    }

    public async Task SmokeAsync(Panel panel)
    {
        await ready.Task.WaitAsync(TimeSpan.FromSeconds(30));
        await VerifyAsync("['findThread','choose','new','settings','showFiles','showBrowser','modelPicker','draft'].every(id=>document.getElementById(id))");
        await VerifyAsync("!document.querySelector('#startScratch').hidden && !document.querySelector('#start').hidden");
        await Browser.ExecuteScriptAsync("document.querySelector('#startScratch').click()");
        await VerifyAsync("!document.querySelector('#draftHeading').hidden && !!document.querySelector('#draftProject').value");
        await Browser.ExecuteScriptAsync("const t=document.querySelector('#draft');t.value='整理项目中的待办事项';t.dispatchEvent(new Event('input',{bubbles:true}))");
        await VerifyAsync("document.querySelector('#saveStatus').textContent === '草稿已保存' && !!JSON.parse(localStorage.selection).threadId");
        await Browser.ExecuteScriptAsync("document.querySelector('#companion').click()");
        await panel.ReturnToWorkspaceAsync();
        await VerifyAsync("document.querySelector('#draft').value === '整理项目中的待办事项'");
        // Exercise both pipe directions at once. Unknown browser result IDs
        // are ignored by the broker, just like a late reply after cancellation.
        var largeReply = JsonSerializer.Serialize(new { type = "browserResult", id = "smoke-late", data = new string('A', 32768) });
        for (int i = 0; i < 32; i++)
        {
            Write(JsonSerializer.Serialize(new { type = "snapshot", requestId = Guid.NewGuid().ToString() }));
            Write(largeReply);
        }
        await VerifyAsync("document.querySelector('#draft').value === '整理项目中的待办事项'");
        Console.WriteLine("Concurrent workspace updates and large browser replies OK");
        await VerifyAsync("document.querySelectorAll('#modelGroups [data-cli]').length === 5 && !!document.querySelector('#modelGroups [data-cli=codex]')");
        await Browser.ExecuteScriptAsync("document.querySelector('#choose').click();document.querySelector('#addProject').click()");
        await VerifyAsync("document.querySelector('#projectName').textContent.includes('示例 项目')");
        await VerifyAsync("document.querySelector('#projects').textContent.includes('整理项目中的待办事项')");
        await Browser.ExecuteScriptAsync("document.querySelector('#settings').click();document.querySelector('[data-setting=providers]').click()");
        await VerifyAsync("!!document.querySelector('.pr-refresh:enabled') && !document.querySelector('.pr-account .pr-actions button:disabled')");
        await Browser.ExecuteScriptAsync("document.querySelector('.pr-new').click()");
        await VerifyAsync("document.querySelectorAll('.pr-add button[aria-pressed]').length === 5 && !!document.querySelector('.pr-add input[name=name]:enabled') && !!document.querySelector('.pr-add input[name=path]')");
        await VerifyAsync("!!window.webkit?.messageHandlers?.fishAppearance && !!window.webkit.messageHandlers.workDictation && !document.querySelector('#dictate').hidden");
        await VerifyAsync("!!window.fishApplyAppearance");
        await VerifyAsync("document.querySelector('[data-panel=appearance]').dataset.available === 'true'");
        await Browser.ExecuteScriptAsync("document.querySelector('[data-setting=appearance]').click()");
        await VerifyAsync("!!document.querySelector('[data-panel=appearance]').shadowRoot?.querySelector('[data-skin=dafeiyu-armor] .whole')");
        await Browser.ExecuteScriptAsync("""
            const skins = document.querySelector('[data-panel=appearance]').shadowRoot
            skins.querySelectorAll('.mode')[2].click()
            """);
        await VerifyAsync("document.documentElement.dataset.fish === 'dark'");
        await Browser.ExecuteScriptAsync("skins.querySelector('[data-skin=dafeiyu-armor] .whole').click()");
        await VerifyAsync("document.documentElement.style.getPropertyValue('--fish-image').includes('dafeiyu-armor')");
        await Browser.ExecuteScriptAsync("""
            const assetTest = new Image()
            assetTest.src = document.documentElement.style.getPropertyValue('--fish-image').split('"')[1]
            window.webkit.messageHandlers.fishAppearance.postMessage({action:'load'}).then(x => window.testSkin = x.state)
            """);
        await VerifyAsync("assetTest.naturalWidth > 0 && window.testSkin?.dark === 'dafeiyu-armor' && testSkin.mode === 'dark'");
        Console.WriteLine("Appearance settings, local assets and persistence OK");
        await Browser.ExecuteScriptAsync("document.querySelector('[data-setting=mcp]').click()");
        await VerifyAsync("document.querySelector('[data-panel=mcp] .mc-meta')?.textContent.includes('仅对工作台会话生效')");
        Console.WriteLine("MCP settings and work scope OK");
        await Browser.ExecuteScriptAsync("document.querySelector('#workSettings').close()");
        await Browser.ExecuteScriptAsync("document.dispatchEvent(new KeyboardEvent('keydown',{key:'n',code:'KeyN',ctrlKey:true,bubbles:true,cancelable:true}))");
        await VerifyAsync("document.querySelector('#newThreadPicker').open");
        await Browser.ExecuteScriptAsync("document.querySelector('#newThreadPicker').close()");
        await VerifyAsync("document.querySelector('#draft').value === ''");
        await SmokeAttachments();
        await Browser.ExecuteScriptAsync("document.querySelector('#showFiles').click()");
        await VerifyAsync("!!document.querySelector('#inspectorBody .file-tree-row>button')");
        await Browser.ExecuteScriptAsync("document.querySelector('#inspectorBody .file-tree-row>button').click()");
        await VerifyAsync("document.querySelector('#inspectorBody .preview-body')?.textContent.includes('throw 1') && !document.querySelector('#inspectorBody script')");
        Console.WriteLine("Workspace navigation, draft, project and inline file preview OK");
        await SmokeDocuments();
        await SmokeVisuals();
        await SmokeTerminal();
        if (browser != null)
        {
            await Browser.ExecuteScriptAsync("document.querySelector('#showBrowser').click()");
            await VerifyAsync("!!document.querySelector('#inspector .web-address input')");
        }
        await Browser.ExecuteScriptAsync("document.querySelector('#issueList [aria-label=新建议题]').click()");
        await VerifyAsync("!!document.querySelector('dialog[open] input[aria-label=议题名称]')");
        await Browser.ExecuteScriptAsync("const n=document.querySelector('dialog[open] input[aria-label=议题名称]');n.value='界面验证';n.form.requestSubmit()");
        await VerifyAsync("!document.querySelector('#issuePage').hidden && document.querySelector('#issueList').innerText.includes('界面验证')");
        outgoing!.Writer.TryComplete();
        await writer.WaitAsync(TimeSpan.FromMilliseconds(timeout));
        await VerifyAsync("!document.querySelector('#reconnect').hidden");
        await Browser.ExecuteScriptAsync("document.querySelector('#reconnect').click()");
        await VerifyAsync("document.querySelector('#reconnect').hidden && document.querySelector('#issueList').innerText.includes('界面验证')");
        if (browser != null) await browser.SmokeAsync(SmokeBrowserCommands);
        if (pageError != null) throw pageError;
        Console.WriteLine("Workspace issues, reconnect and companion round trip OK");
    }
}
