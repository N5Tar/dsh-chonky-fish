using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Media.Imaging;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Microsoft.Win32;

namespace ChonkyFish;

// The shared client owns the theme schema, editor, colors and layout. The native
// host supplies local assets, file dialogs and synchronization between views.
internal sealed class Appearance
{
    private readonly AppearanceConfig spec;
    private readonly string resources, directory, statePath, script;
    private readonly bool smoke;
    private readonly List<(WebView2 View, string[] Pages)> views = new();

    public Appearance(AppearanceConfig spec, string home, bool smoke)
    {
        this.spec = spec;
        this.smoke = smoke;
        resources = Path.Join(AppContext.BaseDirectory, "resources", spec.Resources);
        script = File.ReadAllText(Path.Join(resources, spec.Script));
        directory = home;
        foreach (var part in spec.Directory.Split('/'))
        {
            directory = Path.Join(directory, part);
            if (new DirectoryInfo(directory).LinkTarget != null) throw new IOException("外观目录不可用。");
        }
        statePath = Path.Join(directory, spec.State);
    }

    public static Task<CoreWebView2Environment> Environment(string data, string origin, Appearance? appearance, string? visual = null)
    {
        var registrations = new List<CoreWebView2CustomSchemeRegistration>();
        foreach (var scheme in new[] { appearance?.spec.Scheme, visual })
            if (scheme != null) registrations.Add(new(scheme) { HasAuthorityComponent = true,
                TreatAsSecure = true, AllowedOrigins = { origin } });
        var options = new CoreWebView2EnvironmentOptions(null, null, null, false, registrations);
        return CoreWebView2Environment.CreateAsync(userDataFolder: data, options: options);
    }

    public async Task Attach(WebView2 view, CoreWebView2Environment env, string[] pages)
    {
        var browser = view.CoreWebView2;
        var prefix = spec.Scheme + "://image/";
        browser.AddWebResourceRequestedFilter(prefix + "*", CoreWebView2WebResourceContext.All,
            CoreWebView2WebResourceRequestSourceKinds.All);
        browser.WebResourceRequested += (_, e) =>
        {
            if (!e.Request.Uri.StartsWith(prefix, StringComparison.Ordinal)) return;
            try
            {
                var id = e.Request.Uri[prefix.Length..].Split('?')[0];
                if (!pages.Contains(browser.Source) || e.Request.Method != "GET" ||
                    !Regex.IsMatch(id, @"\A[a-z0-9_-]{1,96}\z")) throw new IOException();
                bool local = Guid.TryParseExact(id, "D", out Guid _);
                var file = local ? Path.Join(ImageFolder(), id + ".png") : Path.Join(resources, id + ".webp");
                var bytes = Read(file, spec.MaxBytes);
                e.Response = env.CreateWebResourceResponse(new MemoryStream(bytes), 200, "OK",
                    "Cache-Control: no-store\r\nContent-Type: image/" + (local ? "png" : "webp"));
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidDataException)
            { e.Response = env.CreateWebResourceResponse(null, 404, "Not Found", ""); }
        };
        views.Add((view, pages));
        browser.WebMessageReceived += (_, e) =>
        {
            var source = e.Source;
            if (source != browser.Source || !pages.Contains(source)) return;
            try
            {
                var json = e.WebMessageAsJson;
                if (!json.StartsWith("{\"type\":\"appearance\",", StringComparison.Ordinal)) return;
                using var doc = JsonDocument.Parse(json);
                var msg = doc.RootElement;
                if (msg.ValueKind != JsonValueKind.Object || !msg.TryGetProperty("type", out var type) ||
                    !type.ValueEquals("appearance") || !msg.TryGetProperty("skinId", out var key) ||
                    !key.TryGetGuid(out var id) || !msg.TryGetProperty("input", out var input)) return;
                var payload = input.Clone();
                view.Dispatcher.InvokeAsync(() =>
                {
                    if (view.CoreWebView2?.Source != source) return;
                    try
                    {
                        var value = Handle(view, payload);
                        if (view.CoreWebView2?.Source == source)
                            browser.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "appearance", skinId = id, value }));
                    }
                    catch (Exception)
                    {
                        if (view.CoreWebView2?.Source == source)
                            browser.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "appearance", skinId = id, error = "外观操作失败，请检查文件格式与大小。" }));
                    }
                });
            }
            catch (Exception error) when (error is JsonException or InvalidOperationException) { }
        };
        // Match WKWebView's document-end injection. At document creation the
        // root element, stylesheet list and workbench bridge do not exist yet.
        await browser.AddScriptToExecuteOnDocumentCreatedAsync(
            "if (window===top && " + JsonSerializer.Serialize(pages) + ".includes(location.href)) " +
            "document.addEventListener('readystatechange',()=>{\n" + script + "\n},{once:true});");
    }

    private string ImageFolder()
    {
        var path = Path.Join(directory, spec.Images);
        if (new DirectoryInfo(path).LinkTarget != null) throw new IOException();
        return path;
    }

    private static byte[] Read(string path, int max)
    {
        if (new FileInfo(path).LinkTarget != null) throw new IOException();
        using var file = File.OpenRead(path);
        if (file.Length > max) throw new InvalidDataException();
        var data = new byte[file.Length];
        file.ReadExactly(data);
        return data;
    }

    private object? Handle(WebView2 view, JsonElement input)
    {
        var action = input.GetProperty("action").GetString();
        switch (action)
        {
            case "chrome":
                view.CoreWebView2.Profile.PreferredColorScheme = input.GetProperty("system").GetBoolean()
                    ? CoreWebView2PreferredColorScheme.Auto : input.GetProperty("dark").GetBoolean()
                    ? CoreWebView2PreferredColorScheme.Dark : CoreWebView2PreferredColorScheme.Light;
                return 0;
            case "finish": return true;
            case "load":
                try
                {
                    if (File.Exists(statePath)) return new { state = JsonSerializer.Deserialize<JsonElement>(Read(statePath, spec.MaxStateBytes)) };
                }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException or JsonException) { }
                return new { };
            case "save":
                var state = input.GetProperty("state");
                var bytes = Encoding.UTF8.GetBytes(state.GetRawText());
                if (bytes.Length > spec.MaxStateBytes || state.ValueKind != JsonValueKind.Object) throw new InvalidDataException();
                Directory.CreateDirectory(directory);
                var temp = statePath + "." + Guid.NewGuid().ToString("N");
                try
                {
                    using (var file = File.Open(temp, FileMode.CreateNew, FileAccess.Write)) file.Write(bytes);
                    File.Move(temp, statePath, true);
                }
                finally { File.Delete(temp); }
                foreach (var (other, pages) in views)
                    if (other != view && other.CoreWebView2 is { } target && pages.Contains(target.Source))
                        target.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "appearance", snapshot = new { state } }));
                return true;
        }
        if (smoke || !view.IsVisible || Window.GetWindow(view) is not { IsActive: true } owner) return null;
        if (action == "export")
        {
            var picker = new SaveFileDialog { FileName = "大肥鱼主题.json", Filter = "JSON|*.json" };
            if (picker.ShowDialog(owner) != true || !picker.FileName.EndsWith(".json", StringComparison.OrdinalIgnoreCase)) return false;
            File.WriteAllText(picker.FileName, input.GetProperty("theme").GetRawText());
            return true;
        }
        if (action is not ("import" or "pick")) return null;
        var open = new OpenFileDialog { Filter = action == "import" ? "JSON|*.json" : "壁纸|*.png;*.jpg;*.jpeg;*.bmp" };
        if (open.ShowDialog(owner) != true) return null;
        if (action == "import") return JsonSerializer.Deserialize<JsonElement>(Read(open.FileName, spec.MaxStateBytes));
        using var image = new MemoryStream(Read(open.FileName, spec.MaxBytes));
        var decoder = BitmapDecoder.Create(image, BitmapCreateOptions.DelayCreation, BitmapCacheOption.None);
        var frame = decoder.Frames[0];
        if ((long)frame.PixelWidth * frame.PixelHeight > spec.MaxPixels) throw new InvalidDataException();
        var encoder = new PngBitmapEncoder();
        encoder.Frames.Add(BitmapFrame.Create(new System.Windows.Media.Imaging.WriteableBitmap(frame)));
        using var png = new MemoryStream();
        encoder.Save(png);
        if (png.Length > spec.MaxBytes) throw new InvalidDataException();
        var folder = Directory.CreateDirectory(ImageFolder());
        var name = Guid.NewGuid().ToString();
        using var output = File.Open(Path.Join(folder.FullName, name + ".png"), FileMode.CreateNew, FileAccess.Write);
        png.WriteTo(output);
        return name;
    }
}
