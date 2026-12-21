using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace ChonkyFish;

// The work page owns only the tab strip, address bar and viewport coordinates.
// Remote pages have a separate WebView2 environment, no pipe or asset mappings.
internal sealed partial class WorkbenchBrowser : IDisposable
{
    private sealed class Tab(string id, string url, int profile)
    {
        internal readonly string Id = id;
        internal readonly int Profile = profile;
        internal readonly WebView2 View = new()
        {
            HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Top,
            Visibility = Visibility.Hidden
        };
        internal string Url = url;
        internal Task Ready = Task.CompletedTask;
        internal bool Loading, Floating, Human;
        internal string? ThreadId, TurnId;
        internal int Generation, Revision;
        internal int? World;
        internal BrowserCursor? Cursor;
        internal bool LocalPointer;
        internal bool Automated, Protected, Idle;
        internal long LastUsed = Environment.TickCount64;
        internal int InFlight;
        internal string Error = "";
    }

    private readonly Grid root;
    private readonly Action<object> reply;
    private readonly string dataDir;
    private readonly int privatePort, maxTabs, maxUrl, toolbar, timeout;
    private readonly Dictionary<string, Tab> tabs = new();
    private Task<CoreWebView2Environment>? environment;
    private Tab? selected;
    private bool disposed, rejectedResource;
    private TaskCompletionSource? smoke;

    // WPF's Panel.ZIndex does not order sibling HwndHosts. Bring only the
    // selected child above the workspace, without activating the parent window.
    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int width, int height, uint flags);

    private static void Reveal(Tab tab)
    {
        tab.View.Visibility = Visibility.Visible;
        const uint noSize = 1, noMove = 2, noActivate = 16;
        if (!SetWindowPos(tab.View.Handle, IntPtr.Zero, 0, 0, 0, 0, noSize | noMove | noActivate))
            throw new InvalidDataException("无法显示内嵌网页。");
        if (tab.LocalPointer)
        {
            tab.Cursor ??= new BrowserCursor(tab.View);
            tab.Cursor.Refresh();
        }
    }

    public WorkbenchBrowser(Grid root, string home, string companionOrigin, Action<object> reply, bool automation)
    {
        this.root = root;
        this.reply = reply;
        privatePort = new Uri(companionOrigin).Port;
        var config = JsonSerializer.Deserialize<JsonElement>(File.ReadAllText(Path.Join(AppContext.BaseDirectory, "shell.json")));
        dataDir = Path.Join(home, config.GetProperty("browserWebDataDir").GetString()!);
        timeout = config.GetProperty("startupTimeoutMs").GetInt32();
        var limits = config.GetProperty("work");
        Automation = automation;
        control = limits.GetProperty("browserControl");
        pageScript = limits.GetProperty("browserScript").GetString()!;
        maxImageBytes = limits.GetProperty("maxImageBytes").GetInt32();
        maxTabs = limits.GetProperty("browserMaxTabs").GetInt32();
        maxUrl = limits.GetProperty("browserMaxUrl").GetInt32();
        toolbar = limits.GetProperty("inspectorToolbarHeight").GetInt32();
    }

    // Block aliases of the companion's loopback address by port, including in
    // redirects, iframes and subresources.
    private bool Allowed(string raw) =>
        raw.Length <= maxUrl && !raw.Any(char.IsControl) && !raw.Contains('\\') &&
        Uri.TryCreate(raw, UriKind.Absolute, out var url) && url.Scheme is "http" or "https" &&
        url.Host.Length > 0 && url.UserInfo.Length == 0 && url.Port > 0 && url.Port != privatePort;

    private string Address(JsonElement msg)
    {
        var raw = msg.GetProperty("url").GetString() ?? "";
        if (!Allowed(raw)) throw new InvalidDataException("仅允许 HTTP 或 HTTPS 网页，不能访问大肥鱼的服务端口。");
        return new Uri(raw).AbsoluteUri;
    }

    private bool Live(Tab tab) => !disposed && tabs.GetValueOrDefault(tab.Id) == tab;

    private void Changed(Tab tab)
    {
        if (!Live(tab)) return;
        var browser = tab.View.CoreWebView2;
        if (Allowed(browser.Source)) tab.Url = browser.Source;
        reply(new
        {
            type = "browserChanged", tab = tab.Id, url = tab.Url, title = browser.DocumentTitle, sleeping = false,
            canGoBack = browser.CanGoBack, canGoForward = browser.CanGoForward,
            loading = tab.Loading, error = tab.Error
        });
    }

    private async Task StartAsync(Tab tab)
    {
        if (new DirectoryInfo(dataDir).LinkTarget != null) throw new IOException();
        if (environment?.IsFaulted == true) environment = null;
        var env = await (environment ??= CoreWebView2Environment.CreateAsync(userDataFolder: dataDir));
        if (!Live(tab)) return;
        var options = env.CreateCoreWebView2ControllerOptions();
        // Independent private cookie stores per open tab, with a bounded set
        // of profile names even after repeated tab creation and disposal.
        options.ProfileName = "Inspector-" + tab.Profile;
        options.IsInPrivateModeEnabled = true;
        await tab.View.EnsureCoreWebView2Async(env, options);
        if (!Live(tab)) return;
        if (smoke != null) Program.TrackBrowser(env);
        var browser = tab.View.CoreWebView2;
        if (!browser.Profile.IsInPrivateModeEnabled) throw new InvalidDataException("未进入隐私模式。");
        var settings = browser.Settings;
        settings.AreHostObjectsAllowed = false;
        settings.IsWebMessageEnabled = false;
        settings.AreDevToolsEnabled = false;
        settings.AreBrowserAcceleratorKeysEnabled = false;
        settings.AreDefaultContextMenusEnabled = false;
        settings.AreDefaultScriptDialogsEnabled = false;
        settings.IsGeneralAutofillEnabled = false;
        settings.IsPasswordAutosaveEnabled = false;
        settings.IsStatusBarEnabled = false;
        settings.HiddenPdfToolbarItems = CoreWebView2PdfToolbarItems.Print |
            CoreWebView2PdfToolbarItems.Save | CoreWebView2PdfToolbarItems.SaveAs;
        tab.View.AllowExternalDrop = false;
        long lastFocusNotice = 0;
        void NotifyFocus()
        {
            if (tab.Floating || selected != tab || !Live(tab)) return;
            var now = Environment.TickCount64;
            if (now - lastFocusNotice < 120) return;
            lastFocusNotice = now;
            reply(new { type = "browserChanged", tab = tab.Id, focused = true });
        }
        tab.View.GotKeyboardFocus += (_, _) => { tab.Protected = true; NotifyFocus(); };
        tab.View.PreviewMouseDown += (_, _) => NotifyFocus();
        tab.View.PreviewMouseWheel += (_, _) => NotifyFocus();
        tab.View.KeyDown += (_, e) =>
        {
            if (Keyboard.Modifiers != ModifierKeys.Control || e.Key is not (Key.T or Key.W or Key.L)) return;
            e.Handled = true;
            if (e.IsRepeat) return;
            var key = e.Key.ToString().ToLowerInvariant();
            // WebView2 blocks its browser process during keyboard events.
            root.Dispatcher.InvokeAsync(() =>
            {
                if (selected != tab || !Live(tab)) return;
                root.Children[0].Focus();
                reply(new { type = "browserShortcut", key });
            });
        };
        browser.NewWindowRequested += (_, e) => e.Handled = true;
        browser.LaunchingExternalUriScheme += (_, e) => e.Cancel = true;
        browser.DownloadStarting += (_, e) =>
        {
            e.Cancel = true;
            e.Handled = true;
            tab.Error = "已阻止下载。";
            Changed(tab);
        };
        browser.SaveAsUIShowing += (_, e) => e.Cancel = true;
        browser.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
        browser.ScreenCaptureStarting += (_, e) => e.Cancel = true;
        browser.BasicAuthenticationRequested += (_, e) => e.Cancel = true;
        browser.ClientCertificateRequested += (_, e) => { e.Cancel = true; e.Handled = true; };
        browser.ServerCertificateErrorDetected += (_, e) => e.Action = CoreWebView2ServerCertificateErrorAction.Cancel;
        browser.NavigationStarting += (_, e) =>
        {
            tab.World = null;
            tab.Revision++;
            e.Cancel = !Allowed(e.Uri);
            tab.Error = e.Cancel ? "已阻止访问此地址。" : "";
            tab.Loading = !e.Cancel;
            Changed(tab);
        };
        browser.FrameNavigationStarting += (_, e) => e.Cancel = !Allowed(e.Uri);
        browser.HistoryChanged += (_, _) => Changed(tab);
        browser.DocumentTitleChanged += (_, _) => Changed(tab);
        browser.SourceChanged += (_, _) => Changed(tab);
        browser.NavigationCompleted += (_, e) =>
        {
            tab.Loading = false;
            tab.Cursor?.Refresh();
            if (!e.IsSuccess && e.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled)
                tab.Error = "网页未能打开，请检查网址或网络。";
            Changed(tab);
            if (smoke == null) return;
            if (e.IsSuccess && e.HttpStatusCode == 200 && rejectedResource) smoke.TrySetResult();
            else smoke.TrySetException(new InvalidDataException("内嵌网页隔离检查失败。"));
        };
        browser.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
        browser.WebResourceRequested += (_, e) =>
        {
            if (!Allowed(e.Request.Uri))
            {
                rejectedResource |= smoke != null && Uri.TryCreate(e.Request.Uri, UriKind.Absolute, out var uri) && uri.Port == privatePort;
                e.Response = env.CreateWebResourceResponse(null, 403, "Forbidden", "");
            }
            else if (smoke != null)
            {
                var html = $"<!doctype html><meta charset=utf-8><title>Isolation</title><img src='http://localhost:{privatePort}/'>" +
                    "<input aria-label='Input'><button onclick=\"this.textContent='Verified'\" >Test</button>";
                e.Response = env.CreateWebResourceResponse(new MemoryStream(Encoding.UTF8.GetBytes(html)), 200, "OK", "Content-Type: text/html");
            }
        };
        await browser.CallDevToolsProtocolMethodAsync("Page.setInterceptFileChooserDialog", "{\"enabled\":true,\"cancel\":true}");
        if (Live(tab)) browser.Navigate(tab.Url);
    }

    private Rect Bounds(JsonElement msg)
    {
        var x = msg.GetProperty("x").GetInt32();
        var y = msg.GetProperty("y").GetInt32();
        var w = msg.GetProperty("width").GetInt32();
        var h = msg.GetProperty("height").GetInt32();
        var vw = msg.GetProperty("viewportWidth").GetInt32();
        var vh = msg.GetProperty("viewportHeight").GetInt32();
        if (x < 0 || y < toolbar || w <= 0 || h <= 0 || vw <= 0 || vh <= 0 || x > vw - w || y > vh - h)
            throw new InvalidDataException("浏览器面板尺寸无效。");
        // The page reports CSS pixels. WPF layout uses device-independent units.
        var sx = root.ActualWidth / vw;
        var sy = root.ActualHeight / vh;
        return new Rect(x * sx, y * sy, w * sx, h * sy);
    }

    private void Hide(Tab tab)
    {
        tab.View.Visibility = Visibility.Hidden;
        if (selected == tab) selected = null;
        if (player == tab) player = null;
    }

    // Keep logical tabs in the inspector. Reclaim only idle automation
    // views, never a manual page, an active task or a visible preview.
    private void MakeRoom()
    {
        if (tabs.Count < maxTabs) return;
        var tab = tabs.Values.Where(t => t.Automated && !t.Protected && !t.Human &&
            t.Idle && t.InFlight == 0 && t.Ready.IsCompletedSuccessfully && !t.Loading &&
            t.View.Visibility == Visibility.Hidden && t != selected && t != player)
            .OrderBy(t => t.LastUsed).FirstOrDefault();
        if (tab == null) throw new InvalidDataException("浏览器实例正在使用中，请先关闭不需要的标签。");
        var url = tab.Url;
        var title = tab.View.CoreWebView2.DocumentTitle;
        Close(tab);
        reply(new { type = "browserChanged", tab = tab.Id, url, title, sleeping = true,
            loading = false, canGoBack = false, canGoForward = false });
    }

    private void Close(Tab tab)
    {
        if (!Live(tab)) return;
        Hide(tab);
        tab.Cursor?.Dispose();
        tab.Cursor = null;
        tabs.Remove(tab.Id);
        root.Children.Remove(tab.View);
        tab.View.Dispose();
    }

    private async Task DispatchAsync(JsonElement msg)
    {
        var id = msg.GetProperty("tab").GetString();
        if (disposed || !Guid.TryParseExact(id, "D", out _)) throw new InvalidOperationException();
        var action = msg.GetProperty("action").GetString();
        tabs.TryGetValue(id!, out var tab);
        bool floating = msg.TryGetProperty("floating", out var surface) && surface.ValueKind == JsonValueKind.True;
        if (!Automation && (floating || action is "control" or "prepare")) throw new InvalidOperationException();
        if (action == "control")
        {
            if (tab != null) SetControl(tab, msg);
            return;
        }
        if (action is "hide" or "close")
        {
            if (tab == null) return;
            if (action == "hide") { if (tab.Floating == floating) Hide(tab); }
            else Close(tab);
            return;
        }
        if (action is "show" or "prepare")
        {
            var rect = action == "show" ? Bounds(msg) : Rect.Empty;
            var created = tab == null;
            if (tab == null)
            {
                MakeRoom();
                var profile = Enumerable.Range(1, maxTabs).First(n => !tabs.Values.Any(t => t.Profile == n));
                tab = new Tab(id!, Address(msg), profile) { Automated = action == "prepare" };
                tabs.Add(tab.Id, tab);
                root.Children.Add(tab.View);
                tab.Ready = StartAsync(tab);
            }
            tab.LastUsed = Environment.TickCount64;
            if (action == "prepare")
            {
                tab.Idle = false;
                await PrepareAsync(tab, msg, created);
                return;
            }
            if (tab.Floating != floating) Hide(tab);
            tab.Floating = floating;
            var previous = floating ? player : selected;
            if (previous != null && previous != tab) Hide(previous);
            if (floating) player = tab;
            else selected = tab;
            tab.View.Margin = new Thickness(rect.X, rect.Y, 0, 0);
            tab.View.Width = rect.Width;
            tab.View.Height = rect.Height;
            try { await tab.Ready; }
            catch { Close(tab); throw; }
            // A resize, modal or tab switch may arrive while WebView2 starts.
            if (Live(tab) && (floating ? player : selected) == tab && tab.Floating == floating) Reveal(tab);
            return;
        }
        if (tab == null || tab != selected) throw new InvalidDataException("当前浏览器标签页不可用。");
        tab.Protected = true;
        await tab.Ready;
        if (!Live(tab) || selected != tab) return;
        var browser = tab.View.CoreWebView2;
        switch (action)
        {
            case "back" when browser.CanGoBack: browser.GoBack(); break;
            case "forward" when browser.CanGoForward: browser.GoForward(); break;
            case "stop": browser.Stop(); break;
            case "reload": browser.Reload(); break;
            case "navigate": browser.Navigate(Address(msg)); break;
            default: throw new InvalidDataException("无法执行此浏览器操作。");
        }
    }

    public async Task HandleAsync(JsonElement msg)
    {
        var requestId = msg.GetProperty("requestId").GetString();
        if (!Guid.TryParseExact(requestId, "D", out _)) return;
        try { await DispatchAsync(msg); }
        catch (Exception error)
        {
            if (!disposed) reply(new { requestId, ok = false, error = error is InvalidDataException ? error.Message : "浏览器无法打开，请重试。" });
            return;
        }
        if (!disposed) reply(new { requestId, ok = true });
    }

    public async Task SmokeAsync(Func<string, Task> check)
    {
        smoke = new(TaskCreationOptions.RunContinuationsAsynchronously);
        var tab = Guid.NewGuid().ToString("D");
        var url = privatePort == 80 ? "https://127.0.0.1/" : "http://127.0.0.1/";
        try
        {
            var show = JsonSerializer.SerializeToElement(new { action = "show", tab, url,
                x = 400, y = toolbar, width = 400, height = 400, viewportWidth = 800, viewportHeight = 600 });
            await DispatchAsync(show);
            await smoke.Task.WaitAsync(TimeSpan.FromMilliseconds(timeout));
            var view = tabs[tab].View;
            var settings = view.CoreWebView2.Settings;
            if (view.Visibility != Visibility.Visible || settings.IsWebMessageEnabled || settings.AreHostObjectsAllowed ||
                settings.AreDevToolsEnabled || view.AllowExternalDrop || Allowed("file:///C:/") || Allowed("javascript:void(0)") ||
                Allowed($"http://127.0.0.1:{privatePort}/") || Allowed($"http://[::1]:{privatePort}/"))
                throw new InvalidDataException("内嵌浏览器权限或地址限制失效。");
            await DispatchAsync(JsonSerializer.SerializeToElement(new { action = "hide", tab }));
            if (view.Visibility != Visibility.Hidden) throw new InvalidDataException("未隐藏内嵌网页。");
            Console.WriteLine("Isolated browser OK");
            await check(url);
        }
        finally
        {
            await DispatchAsync(JsonSerializer.SerializeToElement(new { action = "close", tab }));
            smoke = null;
        }
    }

    public void Dispose()
    {
        foreach (var tab in tabs.Values.ToArray()) Close(tab);
        disposed = true;
    }
}
