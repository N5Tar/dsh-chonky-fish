using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32;

namespace ChonkyFish;

internal sealed partial class Workspace
{
    private readonly Dictionary<string, byte[]> visuals = new(StringComparer.Ordinal);
    private string VisualScheme => limits.GetProperty("visualScheme").GetString()!;

    private void RegisterVisuals(CoreWebView2Environment env)
    {
        Browser.FrameNavigationStarting += (_, e) =>
            e.Cancel = stopped || Browser.Source != Page || !visuals.ContainsKey(e.Uri);
        Browser.AddWebResourceRequestedFilter(VisualScheme + "://*", CoreWebView2WebResourceContext.All,
            CoreWebView2WebResourceRequestSourceKinds.All);
        Browser.WebResourceRequested += (_, e) =>
        {
            var url = e.Request.Uri;
            if (!url.StartsWith(VisualScheme + "://", StringComparison.Ordinal)) return;
            if (stopped || Browser.Source != Page || e.Request.Method != "GET" ||
                e.ResourceContext != CoreWebView2WebResourceContext.Document || !visuals.Remove(url, out var data))
            {
                e.Response = env.CreateWebResourceResponse(null, 403, "Forbidden", "");
                return;
            }
            const string headers = "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\n" +
                "Referrer-Policy: no-referrer\r\nX-DNS-Prefetch-Control: off\r\n" +
                "Content-Security-Policy: sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; " +
                "style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; " +
                "worker-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; " +
                "form-action 'none'; base-uri 'none'";
            e.Response = env.CreateWebResourceResponse(new MemoryStream(data), 200, "OK", headers);
        };
    }

    private void VisualRequest(string requestId, JsonElement input)
    {
        void Reject() => Reply(new { requestId, ok = false, error = "预览内容无效或超出大小限制。" });
        if (input.ValueKind != JsonValueKind.Object || !input.TryGetProperty("action", out var op))
        { Reject(); return; }
        if (op.ValueEquals("discard") && input.TryGetProperty("url", out var address))
        {
            visuals.Remove(address.GetString() ?? "");
            Reply(new { requestId, ok = true, data = true });
            return;
        }
        if (!input.TryGetProperty("html", out var value) || value.ValueKind != JsonValueKind.String ||
            value.GetString() is not { Length: > 0 } html ||
            Encoding.UTF8.GetByteCount(html) > limits.GetProperty("visualMaxBytes").GetInt32())
        { Reject(); return; }
        if (op.ValueEquals("prepare") && visuals.Count < limits.GetProperty("maxEntries").GetInt32())
        {
            var url = $"{VisualScheme}://{Guid.NewGuid():N}/";
            visuals[url] = Encoding.UTF8.GetBytes("<!doctype html><html data-theme=light><meta charset=utf-8>" +
                limits.GetProperty("visualHead").GetString() + html);
            Reply(new { requestId, ok = true, data = url });
        }
        else if (op.ValueEquals("save") && input.TryGetProperty("title", out var title) && title.ValueKind == JsonValueKind.String)
            Dispatcher.InvokeAsync(() => SaveVisual(requestId, html, title.GetString()!));
        else Reject();
    }

    private void SaveVisual(string requestId, string html, string title)
    {
        bool saved = false;
        try
        {
            if (smoke || !IsActive || !CanPrompt) return;
            var name = Path.GetFileNameWithoutExtension(title).Trim();
            if (name.Length == 0 || name.Length > limits.GetProperty("maxPathChars").GetInt32() ||
                name.StartsWith('.') || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) name = "工作台图表";
            var picker = new SaveFileDialog { FileName = name + ".html", Filter = "HTML|*.html",
                Title = "保存原始 HTML。用浏览器打开时，页面脚本将在工作台沙箱外运行。" };
            if (picker.ShowDialog(Window.GetWindow(this)) != true || !CanPrompt ||
                !Path.GetExtension(picker.FileName).Equals(".html", StringComparison.OrdinalIgnoreCase)) return;
            File.WriteAllText(picker.FileName, html);
            saved = true;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException) { }
        finally { Reply(new { requestId, ok = true, data = saved }); }
    }

    private async Task SmokeVisuals()
    {
        await Browser.ExecuteScriptAsync("""
            (async () => {
              const port = window.webkit.messageHandlers.workVisual
              const frame = document.createElement('iframe')
              frame.sandbox = 'allow-scripts allow-forms'
              window.visualTest = {}
              const receive = event => {
                if (event.source !== frame.contentWindow || event.origin !== 'null') return
                if (event.data.fishVisual === 'height') visualTest.layout = true
                if (event.data.offline) visualTest.offline = true
                if (event.data.opaque) visualTest.opaque = true
              }
              window.addEventListener('message', receive)
              const html = `<p>预览</p><script>
                try { void parent.document } catch { parent.postMessage({opaque:true}, '*') }
                fetch('data:text/plain,blocked').catch(() => parent.postMessage({offline:true}, '*'))
              </script>`
              window.finishVisualTest = () => { frame.remove(); window.removeEventListener('message', receive) }
              frame.src = await port.postMessage({action:'prepare', html})
              document.body.append(frame)
            })()
            """);
        await VerifyAsync("visualTest.layout === true && visualTest.offline === true && visualTest.opaque === true");
        if (visuals.Count != 0) throw new InvalidDataException("Visual preview URL was not consumed");
        await Browser.ExecuteScriptAsync("finishVisualTest()");
        Console.WriteLine("Offline visual preview: layout, isolated origin and network policy OK");
    }
}
