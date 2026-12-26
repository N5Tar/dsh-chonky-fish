using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Microsoft.Web.WebView2.Wpf;

namespace ChonkyFish;

// Shared startup welcome & loading curtain coordinator for Companion and Workbench.
// Never touches the user data directory until Companion has verified root ACLs.
internal sealed class Welcome
{
    private readonly WelcomeConfig spec;
    private readonly string directory, statePath, script;
    private readonly bool smoke;
    private readonly Func<bool> workAvailable;
    private readonly Func<string> currentLocale;
    private readonly Action openWork;
    private string? pendingMode;

    public bool Completed { get; private set; }
    public string LastSurface { get; private set; } = "companion";

    public Welcome(WelcomeConfig spec, string home, bool smoke, bool forceLoading,
        Func<bool> workAvailable, Func<string> currentLocale, Action openWork)
    {
        this.spec = spec;
        this.smoke = smoke;
        this.workAvailable = workAvailable;
        this.currentLocale = currentLocale;
        this.openWork = openWork;
        var resources = Path.Join(AppContext.BaseDirectory, "resources", spec.Resources);
        script = File.ReadAllText(Path.Join(resources, spec.Script));
        directory = home;
        foreach (var part in spec.Directory.Split('/'))
        {
            directory = Path.Join(directory, part);
            if (new DirectoryInfo(directory).LinkTarget != null) throw new IOException("欢迎状态目录不可用。");
        }
        statePath = Path.Join(directory, spec.State);
        LoadState();
        if (smoke) pendingMode = null;
        else if (forceLoading) pendingMode = "loading";
        else pendingMode = Completed ? "loading" : "first";
    }

    public static FrameworkElement CreatePreStage()
    {
        var root = new Grid
        {
            IsHitTestVisible = false,
            Background = new LinearGradientBrush(
                Color.FromRgb(243, 249, 255),
                Color.FromRgb(234, 243, 252),
                new Point(0.5, 0.0),
                new Point(0.5, 1.0))
        };
        var center = new Grid
        {
            Width = 160,
            Height = 180,
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 0, 48)
        };
        var halo = new System.Windows.Shapes.Ellipse
        {
            Width = 136,
            Height = 136,
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Center,
            Fill = new RadialGradientBrush(
                Color.FromArgb(58, 72, 168, 255),
                Color.FromArgb(0, 72, 168, 255))
        };
        var waterShadow = new System.Windows.Shapes.Ellipse
        {
            Width = 82,
            Height = 16,
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Bottom,
            Margin = new Thickness(0, 0, 0, 12),
            Fill = new RadialGradientBrush(
                Color.FromArgb(52, 24, 88, 168),
                Color.FromArgb(0, 24, 88, 168))
        };
        center.Children.Add(halo);
        center.Children.Add(waterShadow);
        try
        {
            var spritePath = Path.Join(AppContext.BaseDirectory, "resources/assets/avatar/random/waving/00.png");
            if (File.Exists(spritePath))
            {
                var bitmap = new BitmapImage();
                bitmap.BeginInit();
                bitmap.CacheOption = BitmapCacheOption.OnLoad;
                bitmap.UriSource = new Uri(spritePath);
                bitmap.EndInit();
                bitmap.Freeze();
                center.Children.Add(new Image
                {
                    Source = bitmap,
                    Width = 142,
                    Height = 154,
                    Stretch = Stretch.Uniform,
                    HorizontalAlignment = HorizontalAlignment.Center,
                    VerticalAlignment = VerticalAlignment.Center
                });
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or NotSupportedException) { }
        root.Children.Add(center);
        return root;
    }

    public async Task Attach(WebView2 view, string[] pages, string surface)
    {
        var browser = view.CoreWebView2;
        browser.WebMessageReceived += (_, e) =>
        {
            var source = e.Source;
            if (source != browser.Source || !pages.Contains(source)) return;
            try
            {
                var json = e.WebMessageAsJson;
                if (!json.StartsWith("{\"type\":\"welcome\",", StringComparison.Ordinal)) return;
                using var doc = JsonDocument.Parse(json);
                var msg = doc.RootElement;
                if (msg.ValueKind != JsonValueKind.Object || !msg.TryGetProperty("type", out var type) ||
                    !type.ValueEquals("welcome") || !msg.TryGetProperty("welcomeId", out var key) ||
                    !key.TryGetGuid(out var id) || !msg.TryGetProperty("input", out var input)) return;
                var payload = input.Clone();
                view.Dispatcher.InvokeAsync(() =>
                {
                    if (view.CoreWebView2?.Source != source) return;
                    try
                    {
                        var value = Handle(surface, payload);
                        if (view.CoreWebView2?.Source == source)
                            browser.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "welcome", welcomeId = id, value }));
                    }
                    catch (Exception)
                    {
                        if (view.CoreWebView2?.Source == source)
                            browser.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "welcome", welcomeId = id, error = "启动画面状态读取失败。" }));
                    }
                });
            }
            catch (Exception error) when (error is JsonException or InvalidOperationException) { }
        };
        await browser.AddScriptToExecuteOnDocumentCreatedAsync(
            "if (window===top && " + JsonSerializer.Serialize(pages) + ".includes(location.href)) " +
            "document.addEventListener('readystatechange',()=>{\n" + script + "\n},{once:true});");
    }

    public void RecordSurface(string surface)
    {
        if (smoke || !Completed || !spec.Surfaces.Contains(surface) || LastSurface == surface) return;
        LastSurface = surface;
        SaveState(Completed, LastSurface);
    }

    private object Handle(string pageSurface, JsonElement input)
    {
        if (input.ValueKind != JsonValueKind.Object || !input.TryGetProperty("action", out var actionProp))
            return new { active = false };
        var action = actionProp.GetString();
        switch (action)
        {
            case "load":
                if (smoke || pendingMode == null) return new { active = false };
                var mode = pendingMode;
                if (mode is "loading" or "handoff") pendingMode = null;
                return new
                {
                    active = true,
                    mode,
                    surface = pageSurface,
                    workAvailable = workAvailable(),
                    locale = currentLocale()
                };
            case "choose":
                var chosen = input.TryGetProperty("surface", out var surfProp) ? surfProp.GetString() : "companion";
                if (chosen is not ("companion" or "work")) chosen = "companion";
                if (chosen == "work" && !workAvailable()) return false;
                Completed = true;
                LastSurface = chosen;
                SaveState(true, chosen);
                if (chosen == "work")
                {
                    pendingMode = "handoff";
                    openWork();
                }
                else
                {
                    pendingMode = null;
                }
                return true;
            case "dismiss":
                if (pendingMode != "first") pendingMode = null;
                return true;
            default:
                return new { active = false };
        }
    }

    private void LoadState()
    {
        try
        {
            if (!File.Exists(statePath)) return;
            var info = new FileInfo(statePath);
            if (info.LinkTarget != null || info.Length <= 0 || info.Length > spec.MaxStateBytes) return;
            using var doc = JsonDocument.Parse(File.ReadAllBytes(statePath));
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object ||
                !root.TryGetProperty("schema", out var schema) || schema.GetInt32() != spec.Schema) return;
            Completed = root.TryGetProperty("completed", out var comp) && comp.ValueKind == JsonValueKind.True;
            if (root.TryGetProperty("surface", out var surf) && surf.GetString() is string s && spec.Surfaces.Contains(s))
                LastSurface = s;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException or InvalidOperationException) { }
    }

    private void SaveState(bool completed, string surface)
    {
        try
        {
            if (new DirectoryInfo(directory).LinkTarget != null) return;
            Directory.CreateDirectory(directory);
            var bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { schema = spec.Schema, completed, surface }));
            if (bytes.Length > spec.MaxStateBytes) return;
            var temp = statePath + "." + Guid.NewGuid().ToString("N");
            try
            {
                using (var file = File.Open(temp, FileMode.CreateNew, FileAccess.Write)) file.Write(bytes);
                File.Move(temp, statePath, true);
            }
            finally { File.Delete(temp); }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
    }
}
