using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Media;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace ChonkyFish;

internal sealed class Panel : Window
{
    private readonly System.Windows.Controls.Grid pages = new();
    private readonly WebView2 view = new();
    private readonly FrameworkElement? preStage;
    private Workspace? workspace;
    private readonly Companion host;
    private readonly Action work;
    private readonly Appearance? appearance;
    private readonly Welcome? welcome;
    private bool pending;
    private bool exiting;
    private bool trusted;
    private bool companionLoaded;
    private bool workspaceLoaded;
    private bool showingWorkspace;
    private CoreWebView2 Browser => view.CoreWebView2;
    private string DefaultView => host.Pages.ContainsKey("chat") ? "chat" : host.Pages.ContainsKey("home") ? "home" : "plugins";

    private string L(string zh, string en) => host.IsEnglish ? en : zh;

    public void ApplyLocale(string source)
    {
        Title = workspace is { IsVisible: true } ? L("工作台 · 大肥鱼", "Workbench · ChonkyFish") : L("大肥鱼", "ChonkyFish");
        if (source == "work" && view.CoreWebView2 != null && !string.IsNullOrEmpty(Browser.Source)) Browser.Reload();
    }

    public Panel(Companion host, Action work, Appearance? appearance, Welcome? welcome = null, bool smoke = false)
    {
        this.host = host;
        this.work = work;
        this.appearance = appearance;
        this.welcome = welcome;
        Title = L("大肥鱼", "ChonkyFish");
        Width = Math.Min(1160, SystemParameters.WorkArea.Width * .88);
        Height = Math.Min(810, SystemParameters.WorkArea.Height * .88);
        MinWidth = 720;
        MinHeight = 520;
        Background = new SolidColorBrush(Color.FromRgb(243, 249, 255));
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        if (!smoke)
        {
            preStage = Welcome.CreatePreStage();
            pages.Children.Add(preStage);
            view.Visibility = Visibility.Hidden;
        }
        pages.Children.Add(view);
        Content = pages;
        Closing += (_, e) => { if (!exiting) { e.Cancel = true; Hide(); } };
        Closed += (_, _) => { host.PluginResult -= PluginResult; view.Dispose(); };
    }

    public async Task Initialize(string dataDirectory, bool smoke, bool deferInitialNavigate = false)
    {
        if (smoke)
        {
            ShowActivated = false;
            ShowInTaskbar = false;
            Opacity = 0;
        }
        Show();
        var environment = await Appearance.Environment(dataDirectory, host.Origin, appearance);
        await view.EnsureCoreWebView2Async(environment);
        if (smoke) Program.TrackBrowser(environment);
        Browser.Settings.AreHostObjectsAllowed = false;
        Browser.Settings.AreDevToolsEnabled = false;
        Browser.Settings.IsPasswordAutosaveEnabled = false;
        Browser.Settings.IsGeneralAutofillEnabled = false;
        Browser.Settings.IsStatusBarEnabled = false;
        Browser.NavigationStarting += (_, e) =>
        {
            e.Cancel = !Allowed(e.Uri);
            if (!e.Cancel) trusted = false;
        };
        Browser.NavigationCompleted += (_, e) =>
        {
            trusted = e.IsSuccess && Allowed(Browser.Source);
            if (!smoke && trusted)
            {
                companionLoaded = true;
                if (!showingWorkspace)
                {
                    if (preStage != null) preStage.Visibility = Visibility.Collapsed;
                    view.Visibility = Visibility.Visible;
                    if (IsActive) view.Focus();
                }
            }
        };
        Browser.FrameNavigationStarting += (_, e) => e.Cancel = true;
        Browser.NewWindowRequested += (_, e) => e.Handled = true;
        Browser.PermissionRequested += (_, e) =>
        {
            // Only the chat surface can ask the user for a microphone. The
            // platform's dialog still decides whether to grant access.
            if (e.PermissionKind != CoreWebView2PermissionKind.Microphone || !trusted ||
                !host.Activated.Contains("companion.voice") || !Is("chat", Browser.Source) ||
                !e.Uri.StartsWith(host.Origin + "/", StringComparison.Ordinal))
                e.State = CoreWebView2PermissionState.Deny;
        };
        var allowedPages = host.Pages.Values.ToArray();
        if (appearance != null) await appearance.Attach(view, environment, allowedPages);
        if (welcome != null) await welcome.Attach(view, allowedPages, "companion");
        Browser.WebMessageReceived += OnMessage;
        host.PluginResult += PluginResult;
        if (smoke) await VerifyPages();
        else if (!deferInitialNavigate) Browser.Navigate(host.Pages[DefaultView]);
    }

    public void ShowWorkspace(Workspace page)
    {
        if (exiting) return;
        showingWorkspace = true;
        if (workspace == null)
        {
            workspace = page;
            page.PageReady += () =>
            {
                workspaceLoaded = true;
                if (exiting || workspace != page || !showingWorkspace) return;
                if (preStage != null) preStage.Visibility = Visibility.Collapsed;
                view.Visibility = Visibility.Hidden;
                page.Visibility = Visibility.Visible;
                if (IsActive) page.FocusPage();
            };
            if (preStage != null && !workspaceLoaded) page.Visibility = Visibility.Hidden;
            pages.Children.Add(page);
        }
        welcome?.RecordSurface("work");
        if (preStage == null || workspaceLoaded)
        {
            if (preStage != null) preStage.Visibility = Visibility.Collapsed;
            view.Visibility = Visibility.Hidden;
            page.Visibility = Visibility.Visible;
        }
        else
        {
            view.Visibility = Visibility.Hidden;
            preStage.Visibility = Visibility.Visible;
        }
        Title = L("工作台 · 大肥鱼", "Workbench · ChonkyFish");
        Open();
    }

    public void ShowCompanion()
    {
        welcome?.RecordSurface("companion");
        Open(view.Source == null || (Is("home", Browser.Source) && host.Pages.ContainsKey("chat")) ? DefaultView : null, true);
    }

    public void Open(string? target = null, bool companion = false)
    {
        if (exiting) return;
        if (target != null || companion)
        {
            showingWorkspace = false;
            if (workspace != null) workspace.Visibility = Visibility.Hidden;
            string? navTarget = target ?? (view.CoreWebView2 != null && string.IsNullOrEmpty(Browser.Source) ? DefaultView : null);
            if (navTarget != null && host.Pages.TryGetValue(navTarget, out var url) && Browser.Source != url)
            {
                if (preStage != null && !companionLoaded) preStage.Visibility = Visibility.Visible;
                Browser.Navigate(url);
            }
            if (preStage == null || companionLoaded)
            {
                if (preStage != null) preStage.Visibility = Visibility.Collapsed;
                view.Visibility = Visibility.Visible;
            }
            Title = L("大肥鱼", "ChonkyFish");
        }
        if (!IsVisible) Show();
        if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
        if (ShowActivated) Activate();
        if (workspace is { IsVisible: true }) workspace.FocusPage();
        else if (view.IsVisible) view.Focus();
    }

    public async Task ReturnToWorkspaceAsync()
    {
        for (int i = 0; !view.IsVisible && i < 50; i++) await Task.Delay(50);
        if (!view.IsVisible || workspace?.IsVisible != false || !Is("chat", Browser.Source))
            throw new InvalidDataException("工作台未切回原聊天页。");
        await Browser.ExecuteScriptAsync("document.querySelector('[data-open-work]').click()");
        for (int i = 0; !workspace.IsVisible && i < 50; i++) await Task.Delay(50);
        if (view.IsVisible || !workspace.IsVisible) throw new InvalidDataException("未能从聊天页返回工作台。");
    }

    public void Shutdown()
    {
        exiting = true;
        Close();
    }

    private bool Is(string viewId, string uri) => host.Pages.GetValueOrDefault(viewId) == uri;
    private bool Allowed(string uri) => !exiting && host.Running && host.Pages.ContainsValue(uri);

    private void OnMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (view.Visibility != Visibility.Visible || !trusted || !Allowed(e.Source) || Browser.Source != e.Source) return;
        string json = e.WebMessageAsJson;
        if (Encoding.UTF8.GetByteCount(json) > host.Config.MaxControlBytes) return;
        try
        {
            using var doc = JsonDocument.Parse(json);
            var value = doc.RootElement;
            if (value.ValueKind != JsonValueKind.Object || !value.TryGetProperty("type", out var type)) return;
            if (type.ValueEquals("work.open") && value.EnumerateObject().Count() == 1 && host.Has("work"))
            {
                Dispatcher.InvokeAsync(work);
                return;
            }
            if (pending || !Is("plugins", e.Source) || !type.ValueEquals("plugins.set") ||
                value.EnumerateObject().Count() != 4 || !value.TryGetProperty("id", out var id) ||
                !value.TryGetProperty("enabled", out var enabled) || !value.TryGetProperty("revision", out var revision) ||
                !revision.ValueEquals(host.Catalog.Revision)) return;
            var plugin = host.Catalog.Plugins.FirstOrDefault(p => id.ValueEquals(p.Id));
            bool enable = enabled.GetBoolean();
            if (plugin == null || plugin.Required || plugin.Enabled == enable) return;
            pending = true;
            var expected = host.Catalog.Revision;
            // Leave WebView2's callback before starting a modal native dialog.
            Dispatcher.InvokeAsync(() => Confirm(plugin, enable, expected));
        }
        catch (JsonException) { }
        catch (InvalidOperationException) { }
    }

    private void Confirm(Plugin plugin, bool enabled, string revision)
    {
        bool Current() => !exiting && trusted && view.IsVisible && Is("plugins", Browser.Source)
            && host.Catalog.Revision == revision && host.Running;
        pending = false;
        if (!Current()) return;
        var lines = new List<string>
        {
            host.IsEnglish ? $"{(enabled ? "Enable" : "Disable")} \"{plugin.Title}\"  v{plugin.Version}?" : $"{(enabled ? "启用" : "停用")}「{plugin.Title}」  v{plugin.Version}？",
            host.IsEnglish ? $"Permissions: {Permissions(plugin.Permissions)}" : $"权限　{Permissions(plugin.Permissions)}"
        };
        if (enabled)
        {
            foreach (var child in plugin.Includes)
                lines.Add(host.IsEnglish
                    ? $"Also enables \"{child.Title}\" v{child.Version}: {Permissions(child.Permissions)}"
                    : $"同时启用「{child.Title}」 v{child.Version}　{Permissions(child.Permissions)}");
            if (plugin.Permissions.Contains("work.execute") || plugin.Includes.Any(p => p.Permissions.Contains("work.execute")))
                lines.Add(L("这项功能使用当前用户的完整权限，可执行命令、联网、读写或删除项目内外的文件，无需逐次确认。工作内容可能发送给模型。请只打开可信项目。",
                    "This feature runs with your full user permissions: it can run commands, access the network, and read/edit/delete files outside the project without prompting. Content may be sent to models. Only open trusted projects."));
            if (plugin.Id is "work.cua" or "connections.cua")
                lines.Add(L("桌面操控可读取屏幕、操作本机应用，工具结果可能发送给模型。请仅授权可信的驱动和工具。",
                    "Desktop Control can read the screen and control local apps; tool output may be sent to models. Authorize trusted drivers and tools only."));
            if (plugin.Id == "work.dictation")
                lines.Add(L("开始听写时使用麦克风。启用文本整理后，转写内容可能发送给选定的模型。",
                    "Uses the microphone while dictating. When text cleanup is enabled, transcripts may be sent to the selected model."));
            if (plugin.Id == "work.browser.automation")
                lines.Add(L("执行器可读取和截图当前工作会话的内嵌网页、执行网页脚本、填写和提交表单。网页内容可能发送给模型，网页操作可能更改线上数据。登录时请先接管。",
                    "Executors can inspect, screenshot, run scripts, and submit forms in the active conversation's embedded browser. Take over manually for logins."));
        }
        else
        {
            var affected = new HashSet<string> { plugin.Id };
            int before;
            do
            {
                before = affected.Count;
                foreach (var item in host.Catalog.Plugins)
                    if (item.Enabled && item.Requires.Any(affected.Contains) && affected.Add(item.Id))
                        lines.Add(host.IsEnglish ? $"Affected: {item.Title}" : $"受影响　{item.Title}");
            } while (before != affected.Count);
        }
        lines.Add(L("更改将在退出并重新打开大肥鱼后生效。已有资料会保留。", "Changes take effect after quitting and reopening ChonkyFish. Existing data is preserved."));
        pending = true;
        var result = MessageBox.Show(this, string.Join("\n\n", lines), L("确认插件权限", "Confirm Plugin Permissions"),
            MessageBoxButton.OKCancel, MessageBoxImage.Question, MessageBoxResult.Cancel);
        if (result == MessageBoxResult.OK && Current())
        {
            if (!host.Send(new { type = "plugins.set", id = plugin.Id, enabled, revision })) PluginResult(false);
        }
        else pending = false;
    }

    private string Permissions(string[] permissions) => permissions.Length > 0 ? string.Join(host.IsEnglish ? ", " : "、", permissions) : L("无额外权限", "No extra permissions");

    private void PluginResult(bool success)
    {
        if (!pending || exiting) return;
        pending = false;
        if (!success) MessageBox.Show(this, L("无法保存更改，请检查依赖项后重试。", "Unable to save changes. Check dependencies and try again."), L("插件管理", "Plugins"));
        if (Is("plugins", Browser.Source)) Browser.Reload();
    }

    private async Task VerifyPages()
    {
        if (Allowed(host.Origin + "/") || Allowed(host.Pages["plugins"] + "?extra") ||
            Allowed("https://example.invalid/")) throw new InvalidDataException("导航限制失效。");
        foreach (var page in new[] { "plugins", "home", "chat" })
        {
            var done = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            void LoadedPage(object? sender, CoreWebView2NavigationCompletedEventArgs e)
                => done.TrySetResult(e.IsSuccess && e.HttpStatusCode == 200 && Is(page, Browser.Source));
            Browser.NavigationCompleted += LoadedPage;
            try
            {
                Browser.Navigate(host.Pages[page]);
                string check = page switch
                {
                    "plugins" => "document.querySelector('#plugin-bridge-note')?.hidden && !!document.querySelector('button[data-plugin]:enabled')",
                    "home" => "!!document.querySelector('#open-work:enabled')",
                    _ => "!!document.querySelector('#chat-input') && !!document.querySelector('#messages')"
                };
                if (!await done.Task || await Browser.ExecuteScriptAsync(check) != "true")
                    throw new InvalidDataException($"页面未正常载入 {page}");
                Console.WriteLine($"WebView2 {page} OK");
            }
            finally { Browser.NavigationCompleted -= LoadedPage; }
        }
        Hide();
    }
}
