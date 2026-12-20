using System;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace ChonkyFish;

// FishVisual runs without a companion, workspace, user profile or native
// message ports. Only the trusted outer page can report layout diagnostics.
internal sealed partial class Program
{
    private async Task PreviewVisual()
    {
        string profile = Path.Join(Path.GetTempPath(), "cf-preview-" + Guid.NewGuid().ToString("N"));
        int code = 1;
        try
        {
            var work = JsonSerializer.Deserialize<JsonElement>(File.ReadAllText(Path.Join(AppContext.BaseDirectory, "shell.json"))).GetProperty("work");
            var limits = work.GetProperty("visualPreview");
            var max = work.GetProperty("visualMaxBytes").GetInt32();
            var input = new byte[max+1];
            int size = await Console.OpenStandardInput().ReadAtLeastAsync(input, input.Length, false);
            if (size == 0 || size > max) throw new InvalidDataException("input");
            var doc = "<!doctype html><meta charset=utf-8>" + work.GetProperty("visualHead").GetString() + new UTF8Encoding(false,true).GetString(input,0,size);
            var encoded = Convert.ToBase64String(Encoding.UTF8.GetBytes(doc));
            var width = limits.GetProperty("width").GetInt32();
            var height = limits.GetProperty("viewportHeight").GetInt32();
            using var view = new WebView2();
            var window = new Window { Content=view, ShowActivated=false, ShowInTaskbar=false, Left=-32000, Top=-32000,
                WindowStyle=WindowStyle.None, ResizeMode=ResizeMode.NoResize, Width=width, Height=height };
            window.Show();
            var env = await CoreWebView2Environment.CreateAsync(null, profile);
            TrackBrowser(env);
            await view.EnsureCoreWebView2Async(env);
            var browser = view.CoreWebView2;
            browser.Settings.AreHostObjectsAllowed = false;
            browser.Settings.IsWebMessageEnabled = false;
            browser.Settings.AreDefaultScriptDialogsEnabled = false;
            browser.Settings.AreDevToolsEnabled = false;
            browser.DownloadStarting += (_, e) => e.Cancel = true;
            browser.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
            browser.NewWindowRequested += (_, e) => e.Handled = true;
            bool initial = true;
            browser.NavigationStarting += (_, e) =>
            {
                e.Cancel = !initial;
                initial = false;
            };
            browser.FrameNavigationStarting += (_, e) => e.Cancel = e.Uri is not ("about:srcdoc" or "about:blank");
            browser.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
            browser.WebResourceRequested += (_, e) =>
            {
                if (!e.Request.Uri.StartsWith("data:", StringComparison.Ordinal))
                    e.Response = env.CreateWebResourceResponse(null,403,"Forbidden","");
            };
            var loaded = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            browser.NavigationCompleted += (_, e) => loaded.TrySetResult(e.IsSuccess);
            browser.NavigateToString($$"""
                <!doctype html><meta charset="utf-8">
                <meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src 'unsafe-inline';style-src 'unsafe-inline';frame-src 'self' about:;img-src data: blob:;font-src data:;media-src data: blob:;form-action 'none';base-uri 'none'">
                <style>*{margin:0;border:0}iframe{width:100%;height:100vh;display:block}</style>
                <iframe sandbox="allow-scripts"></iframe><script>
                const frame=document.querySelector('iframe'), report={height:0,consoleMessages:[]}
                onmessage=({source,data})=>{
                  if(source!==frame.contentWindow || !data) return
                  if(data.fishVisual==='height' && Number.isFinite(data.value))report.height=Math.max(1,Math.ceil(data.value))
                  if(data.fishVisual==='console' && typeof data.value==='string' && report.consoleMessages.length<{{limits.GetProperty("maxConsoleMessages").GetInt32()}})
                    report.consoleMessages.push(data.value.slice(0,{{limits.GetProperty("maxConsoleChars").GetInt32()}}))
                }
                frame.srcdoc=new TextDecoder().decode(Uint8Array.from(atob('{{encoded}}'),c=>c.charCodeAt(0)))
                </script>
                """);
            if (!await loaded.Task) throw new InvalidDataException("navigation");
            await Task.Delay(450);
            var result = JsonSerializer.Deserialize<JsonElement>(await browser.ExecuteScriptAsync("report"));
            height = result.GetProperty("height").GetInt32();
            if (height <= 0) throw new InvalidDataException("layout");
            window.Height = Math.Min(height,limits.GetProperty("maxCaptureHeight").GetInt32());
            await Task.Delay(150);
            using var bytes = new MemoryStream();
            await browser.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,bytes);
            Console.OutputEncoding = new UTF8Encoding(false);
            Console.Write(JsonSerializer.Serialize(new {height, consoleMessages=result.GetProperty("consoleMessages"), png=Convert.ToBase64String(bytes.ToArray())}));
            window.Close();
            code = 0;
        }
        catch (InvalidDataException error) { Console.Error.WriteLine(error.Message); }
        catch (Exception error) { Console.Error.WriteLine(error.GetType().Name); }
        try
        {
            await Task.WhenAll(browserExits).WaitAsync(TimeSpan.FromSeconds(3));
            if (Directory.Exists(profile)) Directory.Delete(profile,true);
        }
        catch (Exception) { /* An exiting browser may still hold a cache file. */ }
        Shutdown(code);
    }
}
