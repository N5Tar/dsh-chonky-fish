using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Microsoft.Win32;

namespace ChonkyFish;

internal sealed class Workspace : Grid, IDisposable
{
    private const string Domain = "workspace.chonkyfish.invalid";
    private const string Page = "https://" + Domain + "/index.html";
    private readonly WebView2 view = new();
    private readonly string home;
    private readonly string[] grants;
    private readonly Action companion;
    private readonly WorkbenchBrowser? browser;
    private readonly bool smoke;
    private Exception? pageError;
    private readonly HashSet<string> starting = new();
    public bool IsActive => IsVisible && Window.GetWindow(this)?.IsActive == true;
    private readonly JsonElement limits;
    private readonly string webData;
    private readonly int timeout;
    private readonly TaskCompletionSource ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private TaskCompletionSource<bool>? flushed;
    private NativeProcess? worker;
    private Task? shutdown;
    private bool stopped, disconnected, navigating, running;
    public event Action<string>? Notice;
    private CoreWebView2 Browser => view.CoreWebView2;

    public Workspace(string home, string[] activated, string companionOrigin, Action companion, bool smoke)
    {
        this.home = home;
        this.companion = companion;
        this.smoke = smoke;
        grants = activated.Where(id => id is "work.workspace" or "work.visual" or "work.inspector" or "work.codex"
            or "work.files" or "work.browser" or "work.details" or "work.issues" or "work.notice").Distinct().ToArray();
        if (!new[] { "work.workspace", "work.visual", "work.inspector" }.All(grants.Contains))
            throw new InvalidOperationException("工作台尚未启用。");
        var config = JsonSerializer.Deserialize<JsonElement>(File.ReadAllText(Path.Join(AppContext.BaseDirectory, "shell.json")));
        limits = config.GetProperty("work");
        webData = Path.Join(home, config.GetProperty("workWebDataDir").GetString()!);
        timeout = config.GetProperty("shutdownTimeoutMs").GetInt32();
        Children.Add(view);
        if (grants.Contains("work.browser"))
            browser = new WorkbenchBrowser(this, home, companionOrigin, Reply);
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
        browser?.Dispose();
        worker?.Dispose();
        view.Dispose();
    }

    public bool ConfirmStop() => (!running && starting.Count == 0) || disconnected || smoke ||
        MessageBox.Show(Window.GetWindow(this), "还有工作任务正在运行。退出将停止任务并保留草稿，继续吗？",
            "大肥鱼", MessageBoxButton.YesNo, MessageBoxImage.Question, MessageBoxResult.No) == MessageBoxResult.Yes;

    private async Task StartAsync()
    {
        if (new DirectoryInfo(webData).LinkTarget != null) throw new IOException("工作台浏览器目录不可用。");
        var env = await CoreWebView2Environment.CreateAsync(userDataFolder: webData);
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
        Browser.FrameNavigationStarting += (_, e) => e.Cancel = true;
        Browser.NewWindowRequested += (_, e) => e.Handled = true;
        Browser.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
        Browser.DownloadStarting += (_, e) => e.Cancel = true;
        Browser.NavigationCompleted += (_, e) =>
        {
            if (!e.IsSuccess && !stopped && Browser.Source != Page) Fail(new IOException("工作台资源加载失败。"));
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
        previous?.Dispose();
        disconnected = false;
        starting.Clear();
        running = false;
        worker = new NativeProcess(home, "app/desktop/work/host.js",
            new() { ["CHONKYFISH_WORK_PLUGINS"] = string.Join(',', grants) });
        _ = PumpAsync(worker);
    }

    private void Fail(Exception error)
    {
        if (stopped || disconnected) return;
        disconnected = true;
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
                if (running || starting.Count != 0)
                {
                    using var doc = JsonDocument.Parse(line);
                    if (doc.RootElement.TryGetProperty("requestId", out var id) && id.GetString() is string key) starting.Remove(key);
                    if (doc.RootElement.TryGetProperty("state", out var state))
                        running = state.GetProperty("threads").EnumerateArray().Any(t =>
                            t.GetProperty("status").GetString() is "starting" or "running" or "waiting" or "cancelling");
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

    private void Receive(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (stopped || e.Source != Page || Browser.Source != Page) return;
        try
        {
            string json = e.WebMessageAsJson;
            if (json.Contains('\n') || json.Contains('\r')) return;
            var msg = JsonSerializer.Deserialize<JsonElement>(json);
            var type = msg.GetProperty("type").GetString();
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
                "snapshot" or "history" or "historyIndex" or "stepOutput" or "agentThread" or "openScratch"
                    or "createThread" or "saveSessionDraft" or "saveDraft" or "moveSessionDraft" or "renameThread"
                    or "pinProject" or "removeProject" or "deleteThread" or "markRead" or "setSettled" or "forkThread"
                    or "cancel" or "answer" or "answerQuestions" or "manageFollowUp" or "setFollowUpMode"
                    or "refreshModels" or "loadModels" or "providerSettings" => true,
                "startTurn" or "followUp" or "retryTurn" => shutdown == null && grants.Contains("work.codex"),
                "setNotice" => grants.Contains("work.notice"),
                "issues" => grants.Contains("work.issues"),
                "listFiles" or "readFile" => grants.Contains("work.files"),
                "threadDetails" or "gitPreview" => grants.Contains("work.details"),
                _ => false,
            };
            if (!allowed)
            {
                Reply(new { requestId, ok = false, error = "Windows 尚未启用此项能力。" });
                return;
            }
            if (type is "removeProject" or "deleteThread")
            {
                Dispatcher.InvokeAsync(() => ConfirmRemoval(type, requestId, json));
                return;
            }
            if (type is "startTurn" or "retryTurn" or "followUp") starting.Add(requestId);
            Write(json);
        }
        catch (Exception error) when (error is InvalidOperationException or JsonException or KeyNotFoundException)
        { if (smoke) Console.WriteLine(error); }
    }

    private void Write(string json)
    {
        try { worker!.Process.StandardInput.WriteLine(json); }
        catch (Exception error) when (error is IOException or InvalidOperationException) { Fail(error); }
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
            worker.Process.StandardInput.Close();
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
        await Browser.ExecuteScriptAsync("document.querySelector('#choose').click();document.querySelector('#addProject').click()");
        await VerifyAsync("document.querySelector('#projectName').textContent.includes('示例 项目')");
        await VerifyAsync("document.querySelector('#projects').textContent.includes('整理项目中的待办事项')");
        await Browser.ExecuteScriptAsync("document.querySelector('#settings').click();document.querySelector('[data-setting=providers]').click()");
        await VerifyAsync("!!document.querySelector('.pr-account [data-windows-permissions]') && document.querySelector('.pr-new').disabled");
        await Browser.ExecuteScriptAsync("document.querySelector('#workSettings').close()");
        await Browser.ExecuteScriptAsync("document.dispatchEvent(new KeyboardEvent('keydown',{key:'n',code:'KeyN',ctrlKey:true,bubbles:true,cancelable:true}))");
        await VerifyAsync("document.querySelector('#newThreadPicker').open");
        await Browser.ExecuteScriptAsync("document.querySelector('#newThreadPicker').close()");
        await VerifyAsync("document.querySelector('#draft').value === ''");
        await Browser.ExecuteScriptAsync("document.querySelector('#showFiles').click()");
        await VerifyAsync("!!document.querySelector('#inspectorBody .file-tree-row>button')");
        await Browser.ExecuteScriptAsync("document.querySelector('#inspectorBody .file-tree-row>button').click()");
        await VerifyAsync("document.querySelector('#inspectorBody .preview-body')?.textContent.includes('throw 1') && !document.querySelector('#inspectorBody script')");
        Console.WriteLine("Workspace navigation, draft, project and inline file preview OK");
        if (browser != null)
        {
            await Browser.ExecuteScriptAsync("document.querySelector('#showBrowser').click()");
            await VerifyAsync("!!document.querySelector('#inspector .web-address input')");
            await browser.SmokeAsync();
            Console.WriteLine("Isolated browser OK");
        }
        await Browser.ExecuteScriptAsync("document.querySelector('#issueList [aria-label=新建议题]').click()");
        await VerifyAsync("!!document.querySelector('dialog[open] input[aria-label=议题名称]')");
        await Browser.ExecuteScriptAsync("const n=document.querySelector('dialog[open] input[aria-label=议题名称]');n.value='界面验证';n.form.requestSubmit()");
        await VerifyAsync("!document.querySelector('#issuePage').hidden && document.querySelector('#issueList').innerText.includes('界面验证')");
        worker!.Process.StandardInput.Close();
        await VerifyAsync("!document.querySelector('#reconnect').hidden");
        await Browser.ExecuteScriptAsync("document.querySelector('#reconnect').click()");
        await VerifyAsync("document.querySelector('#reconnect').hidden && document.querySelector('#issueList').innerText.includes('界面验证')");
        if (pageError != null) throw pageError;
        Console.WriteLine("Workspace issues, reconnect and companion round trip OK");
    }
}
