using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;

namespace ChonkyFish;

internal record Frame(string File);
internal record Avatar(int IdleFrame, Frame[] Frames);
internal record Factory(string Native, string Version, string[] Requires);
internal record ChatConfig(int MaxBodyBytes);
internal record AppearanceConfig(string Directory, string State, string Images, string Scheme, string Resources, string Script,
    int MaxBytes, int MaxPixels, int MaxStateBytes);
internal record WelcomeConfig(string Directory, string State, string Resources, string Script,
    int Schema, int MaxStateBytes, int MinLoadingMs, int MaxLoadingMs, int FadeOutMs, string[] Surfaces);
internal record ShellConfig(string DataDir, string WebDataDir, Dictionary<string, string> Pages, Dictionary<string, Factory> Factories,
    string Turn, ChatConfig Chat, Avatar Avatar, AppearanceConfig Appearance, WelcomeConfig Welcome, int StartupTimeoutMs, int ShutdownTimeoutMs, int MaxControlBytes,
    int NoticeCooldownMs, int AvailabilityTimeoutMs)
{
    public static ShellConfig Load() => JsonSerializer.Deserialize<ShellConfig>(
        File.ReadAllText(Path.Join(AppContext.BaseDirectory, "shell.json")), JsonSerializerOptions.Web)
        ?? throw new InvalidDataException("未找到桌面配置。");
}

internal record Grant(string Id, string Title, string Version, string[] Permissions);
internal record Plugin(string Id, string Title, string Version, string? Native, string[] Requires, string[] Views,
    string[] Permissions, Grant[] Includes, bool Required, bool Enabled);
internal record Catalog(string Revision, string[] Active, Plugin[] Plugins)
{
    public HashSet<string> Bind(Dictionary<string, Factory> factories)
    {
        var accepted = new HashSet<string>();
        foreach (var plugin in Plugins)
        {
            if (!Active.Contains(plugin.Id) || !plugin.Enabled) continue;
            if (factories.TryGetValue(plugin.Id, out var factory)
                ? factory.Native != plugin.Native || factory.Version != plugin.Version
                : plugin.Native != null) continue;
            accepted.Add(plugin.Id);
        }
        // Reject incomplete groups including required children, regardless of registration order.
        int count;
        do
        {
            count = accepted.Count;
            foreach (var plugin in Plugins)
            {
                var required = factories.TryGetValue(plugin.Id, out var factory) ? factory.Requires : plugin.Requires;
                if (required.Any(id => !accepted.Contains(id))) accepted.Remove(plugin.Id);
            }
        } while (count != accepted.Count);
        return accepted;
    }
}

// All callbacks enter on the UI dispatcher. Never use WebView content to decide the
// permission list, port, registered routes, plugin identities or activated set.
internal sealed class Companion : IDisposable
{
    private readonly NativeProcess child;
    private readonly TaskCompletionSource ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly Task loop;
    private readonly TaskCompletionSource stopped = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private bool closing;
    public ShellConfig Config { get; }
    public Catalog Catalog { get; private set; } = null!;
    public HashSet<string> Activated { get; private set; } = [];
    public Dictionary<string, string> Pages { get; } = new();
    public string Origin { get; private set; } = "";
    public string CurrentLocale { get; private set; } = "zh-CN";
    public bool IsEnglish => CurrentLocale == "en";
    public event Action<int>? Frame;
    public event Action<bool>? Power;
    public event Action<string, string>? LocaleChanged;
    public event Action<bool>? PluginResult;
    public event Action<string>? Available;
    public event Action? Disconnected;
    public bool Running => !closing && !child.Process.HasExited;
    public bool Has(string native) => Catalog.Plugins.Any(p => p.Native == native && Activated.Contains(p.Id));

    public Companion(ShellConfig config, string home)
    {
        Config = config;
        child = new NativeProcess(home, "app/windows/host/main.mjs",
            new()
            {
                ["CHONKYFISH_SYSTEM_LOCALE"] = Environment.GetEnvironmentVariable("CHONKYFISH_SYSTEM_LOCALE")
                    ?? CultureInfo.CurrentUICulture.Name,
            });
        loop = ReadOutput();
    }

    public void UpdateLocale(string locale, string source)
    {
        if (locale is not ("zh-CN" or "en") || CurrentLocale == locale) return;
        CurrentLocale = locale;
        LocaleChanged?.Invoke(locale, source);
    }

    public Task WaitUntilReady() => ready.Task.WaitAsync(TimeSpan.FromMilliseconds(Config.StartupTimeoutMs));

    private void Publish(int port)
    {
        if (Catalog == null || port is <= 0 or > 65535 || Origin.Length != 0) throw new InvalidDataException();
        Activated = Catalog.Bind(Config.Factories);
        Origin = $"http://127.0.0.1:{port}";
        foreach (var entry in Catalog.Plugins.Where(p => Activated.Contains(p.Id)))
            foreach (var view in entry.Views)
                if (Config.Pages.TryGetValue(view, out string? path))
                    Pages.Add(view, Origin + path);
        if (!Has("plugins") || !Pages.ContainsKey("plugins")) throw new InvalidDataException("插件管理入口不可用。");
        ready.TrySetResult();
    }

    private void Handle(string line)
    {
        var separator = line.IndexOf('=');
        if (separator < 0) return;
        string value = line[(separator + 1)..];
        switch (line[..separator])
        {
            case "PLUGINS":
                Catalog = JsonSerializer.Deserialize<Catalog>(value, JsonSerializerOptions.Web) ?? throw new InvalidDataException();
                break;
            case "PORT":
                Publish(int.Parse(value, NumberStyles.None, CultureInfo.InvariantCulture));
                break;
            case "AVATAR":
                if (int.TryParse(value, out var index)) Frame?.Invoke(index);
                break;
            case "PREF:preventIdleSleep":
                Power?.Invoke(value == "1" && Origin != "" && Has("preferences"));
                break;
            case "PREF:locale":
                UpdateLocale(value, "companion");
                break;
            case "PLUGIN_RESULT":
                using (var message = JsonDocument.Parse(value))
                    PluginResult?.Invoke(message.RootElement.GetProperty("ok").GetBoolean());
                break;
            case "PET_AVAILABILITY":
                using (var response = JsonDocument.Parse(value))
                {
                    var obj = response.RootElement;
                    if (obj.EnumerateObject().Count() == 2 && obj.GetProperty("available").GetBoolean()
                        && obj.GetProperty("requestId").GetString() is string id) Available?.Invoke(id);
                }
                break;
            case "SHUTDOWN" when value == "OK":
                stopped.TrySetResult();
                break;
        }
    }

    private async Task ReadOutput()
    {
        try
        {
            var stream = child.Process.StandardOutput;
            var buffer = new char[4096];
            var line = new StringBuilder();
            int count;
            while ((count = await stream.ReadAsync(buffer.AsMemory())) > 0)
            {
                for (int i = 0; i < count; i++)
                {
                    if (buffer[i] != '\n')
                    {
                        if (line.Length >= Config.MaxControlBytes) throw new InvalidDataException();
                        line.Append(buffer[i]);
                        continue;
                    }
                    var message = line.ToString().TrimEnd('\r');
                    line.Clear();
                    if (Encoding.UTF8.GetByteCount(message) > Config.MaxControlBytes) throw new InvalidDataException();
                    Handle(message);
                }
            }
        }
        catch (Exception error)
        {
            ready.TrySetException(error);
        }
        finally
        {
            ready.TrySetException(new InvalidOperationException("桌面服务未就绪。请检查资料目录权限与正在运行的大肥鱼实例。"));
            if (!closing && ready.Task.IsCompletedSuccessfully) Disconnected?.Invoke();
        }
    }

    public bool Send(object message)
    {
        if (!Running) return false;
        try
        {
            string json = JsonSerializer.Serialize(message);
            if (Encoding.UTF8.GetByteCount(json) > Config.MaxControlBytes) return false;
            child.Process.StandardInput.WriteLine(json);
            return true;
        }
        catch (IOException) { return false; }
        catch (InvalidOperationException) { return false; }
    }

    public async Task<bool> ShutdownAsync()
    {
        if (closing) return false;
        bool sent = Send(new { type = "shutdown" });
        closing = true;
        try
        {
            child.Process.StandardInput.Close();
            await Task.WhenAll(child.Process.WaitForExitAsync(), loop)
                .WaitAsync(TimeSpan.FromMilliseconds(Config.ShutdownTimeoutMs));
            return sent && stopped.Task.IsCompletedSuccessfully && child.Process.ExitCode == 0;
        }
        catch (TimeoutException) { return false; }
        catch (IOException) { return false; }
    }

    public void Dispose()
    {
        closing = true;
        child.Dispose();
    }
}
