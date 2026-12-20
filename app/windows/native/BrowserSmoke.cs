using System;
using System.IO;
using System.Text.Json;
using System.Threading.Tasks;

namespace ChonkyFish;

internal sealed partial class Workspace
{
    // Inject only a synthetic running thread into the disposable smoke
    // document. WebResourceRequested serves all of its pages in memory.
    private async Task SmokeBrowserCommands(string url)
    {
        if (!smoke) throw new InvalidOperationException();
        var threadId = Guid.NewGuid().ToString();
        var turnId = Guid.NewGuid().ToString();
        var projectId = Guid.NewGuid().ToString();
        Reply(new { type = "update", state = new {
            revision = int.MaxValue, providers = new { codex = new { available = true } },
            projects = new[] { new { id = projectId, name = "Browser", path = home } },
            threads = new[] { new { id = threadId, turnId, projectId, status = "running", title = "Browser test",
                provider = "codex", draft = "", messages = Array.Empty<object>() } }
        } });
        await VerifyAsync("!!document.querySelector('.thread[data-thread-id=\"" + threadId + "\"]')");
        await Browser.ExecuteScriptAsync("document.querySelector('.thread[data-thread-id=\"" + threadId + "\"]').click()");
        async Task<JsonElement> Run(object command, bool denied = false)
        {
            var frame = JsonSerializer.SerializeToElement(new { id = Guid.NewGuid().ToString(), threadId, turnId, command });
            try
            {
                var result = JsonSerializer.SerializeToElement(await DispatchBrowserCommand(frame).WaitAsync(TimeSpan.FromSeconds(6)));
                if (result.TryGetProperty("error", out var error)) throw new InvalidDataException(error.GetString());
                if (!denied) return result;
            }
            catch (InvalidDataException) when (denied) { return default; }
            throw new InvalidDataException("An unauthorized browser action succeeded.");
        }
        var opened = await Run(new { operation = "open", url, reuseExistingTab = false });
        var tabId = opened.GetProperty("tabId").GetString();
        await VerifyAsync("!!document.querySelector('.win-web-player')");
        async Task<JsonElement> Snapshot()
        {
            for (int i = 0; i < 40; i++)
            {
                var result = await Run(new { operation = "snapshot", tabId, includeImage = true });
                if (!result.TryGetProperty("pending", out _)) return result;
                await Task.Delay(100);
            }
            throw new InvalidDataException("Browser readiness timeout.");
        }
        var snapshot = await Snapshot();
        var tree = snapshot.GetProperty("accessibilityTree").GetString()!;
        if (!snapshot.GetProperty("png").GetString()!.StartsWith("iVBOR") || !tree.Contains("Test"))
            throw new InvalidDataException("Missing screenshot or controls.");
        var locator = "aria-ref=" + tree.Split("Test\" [ref=")[1].Split(']')[0];
        var click = new { operation = "act", tabId, action = "click", locator };
        await Run(new { operation = "act", tabId, action = "type", locator = "input", text = "中文输入" });
        await Run(click);
        var wait = await Run(new { operation = "wait_for", tabId, text = "Verified" });
        if (wait.GetProperty("pending").GetBoolean()) throw new InvalidDataException("Click failed.");
        var read = await Run(new { operation = "evaluate", tabId, expression = "document.querySelector('input').value" });
        if (read.GetProperty("value").GetString() != "中文输入") throw new InvalidDataException("Type failed.");
        await Run(new { operation = "handoff", tabId });
        await Run(click, true);
        await VerifyAsync("document.querySelector('.win-web-player button')?.textContent === '交还控制'");
        await Browser.ExecuteScriptAsync("document.querySelector('.win-web-player button').click()");
        await Run(click, true);
        await Run(new { operation = "act", tabId, action = "click", locator = "button" });
        await Run(new { operation = "snapshot", tabId = Guid.NewGuid().ToString() }, true);
        await Run(new { operation = "resize", tabId, viewport = new { mode = "freeform", width = 640, height = 480 } });
        await Run(new { operation = "set_appearance", tabId, colorScheme = "dark" });
        var metrics = await Run(new { operation = "evaluate", tabId,
            expression = "innerWidth===640 && innerHeight===480 && matchMedia('(prefers-color-scheme:dark)').matches" });
        if (!metrics.GetProperty("value").GetBoolean()) throw new InvalidDataException("Browser emulation failed.");
        await Browser.ExecuteScriptAsync("document.querySelectorAll('.win-web-player button')[1].click()");
        await VerifyAsync("!document.querySelector('.win-web-player') && !!document.querySelector('#inspector .takeover')");
        var docked = await Run(new { operation = "evaluate", tabId, expression = "document.querySelector('input').value" });
        if (docked.GetProperty("value").GetString() != "中文输入") throw new InvalidDataException("Docking replaced the page.");
        await Run(new { operation = "navigate", tabId, url = url + "next" });
        await Snapshot();
        await Run(click, true);
        await Run(new { operation = "close", tabId });
        await VerifyAsync("!document.querySelector('.win-web-player')");
        Console.WriteLine("Browser automation: snapshot, PNG, refs, type, click, wait, handoff, resize, appearance, docking, navigation, stale/foreign refs OK");
    }
}
