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
        var other = await Run(new { operation = "open", url, reuseExistingTab = false, parallelTask = true });
        var secondId = other.GetProperty("tabId").GetString();
        if (secondId == tabId) throw new InvalidDataException("New browser task reused a tab.");
        await VerifyAsync("document.querySelectorAll('.win-web-player').length===2 && !!document.querySelector('.win-web-player.is-covered')");
        await Browser.ExecuteScriptAsync("document.querySelector('.win-web-player.is-covered strong').click()");
        await VerifyAsync("document.querySelectorAll('.win-web-player').length===2");
        for (int n = 0; n < 50; n++) {
            var status = await Run(new { operation = "snapshot", tabId = secondId });
            if (!status.TryGetProperty("pending", out _)) break;
            await Task.Delay(100);
        }
        await Task.WhenAll(
            Run(new { operation = "act", tabId, action = "type", locator = "input", text = "First" }),
            Run(new { operation = "act", tabId = secondId, action = "type", locator = "input", text = "Second" }));
        var values = await Task.WhenAll(
            Run(new { operation = "evaluate", tabId, expression = "document.querySelector('input').value" }),
            Run(new { operation = "evaluate", tabId = secondId, expression = "document.querySelector('input').value" }));
        if (values[0].GetProperty("value").GetString() != "First" || values[1].GetProperty("value").GetString() != "Second")
            throw new InvalidDataException("Concurrent browser inputs crossed tabs.");
        await Run(new { operation = "close", tabId = secondId });
        await VerifyAsync("document.querySelectorAll('.win-web-player').length===1");
        Console.WriteLine("Concurrent WebView2 input and stacked previews OK");
        snapshot = await Snapshot();
        var tree = snapshot.GetProperty("accessibilityTree").GetString()!;
        if (!snapshot.GetProperty("png").GetString()!.StartsWith("iVBOR") || !tree.Contains("Test"))
            throw new InvalidDataException("Missing screenshot or controls.");
        var locator = "aria-ref=" + tree.Split("Test\" [ref=")[1].Split(']')[0];
        var click = new { operation = "act", tabId, action = "click", locator };
        await Run(new { operation = "act", tabId, action = "type", locator = "input", text = "中文输入", clear = true });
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
        // Keep more logical tabs than native controllers. The first tab
        // must become dormant and re-open under the same ID on demand.
        int count = limits.GetProperty("browserMaxTabs").GetInt32() + 2;
        var keys = new string[count];
        async Task<JsonElement> Read(string id)
        {
            for (int i = 0; i < 50; i++)
            {
                var row = await Run(new { operation = "snapshot", tabId = id });
                if (!row.TryGetProperty("pending", out _)) return row;
                await Task.Delay(40);
            }
            throw new InvalidDataException("Reclaimed page failed to load.");
        }
        var rootPage = await Run(new { operation = "open", url, reuseExistingTab = false });
        var rootId = rootPage.GetProperty("tabId").GetString()!;
        await Read(rootId);
        var firstWorker = "";
        var lastWorker = "";
        for (int i = 0; i < 6; i++)
        {
            var work = await Run(new { operation = "open", url = url + i, parallelTask = true, reuseExistingTab = false });
            lastWorker = work.GetProperty("tabId").GetString()!;
            if (i == 0) firstWorker = lastWorker;
            var loaded = await Read(lastWorker);
            if (loaded.GetProperty("tabs").GetArrayLength() != 2 || loaded.GetProperty("url").GetString() != url + i)
                throw new InvalidDataException("Incorrect pooled navigation or tab count.");
            await Run(new { operation = "status", tabId = lastWorker, retire = true });
        }
        await Run(new { operation = "act", tabId = firstWorker, action = "click", locator = "button" }, true);
        var restored = await Read(firstWorker);
        if (firstWorker == lastWorker || restored.GetProperty("url").GetString() != url + "0" ||
            restored.GetProperty("tabs").GetArrayLength() != 2)
            throw new InvalidDataException("Pooled page handle no longer identifies the same URL.");
        await Run(new { operation = "close", tabId = firstWorker });
        await Run(new { operation = "close", tabId = rootId });
        Console.WriteLine("Reused one WebView2 worker across six pages, rejected stale action and restored URL OK");
        for (int i = 0; i < count; i++)
        {
            var openedTab = await Run(new { operation = "open", url = url + i, reuseExistingTab = false });
            keys[i] = openedTab.GetProperty("tabId").GetString()!;
            await Read(keys[i]);
            await Run(new { operation = "status", tabId = keys[i], retire = true });
        }
        var tabs = (await Run(new { operation = "status" })).GetProperty("tabs");
        bool slept = false;
        foreach (var row in tabs.EnumerateArray())
            if (row.GetProperty("tabId").GetString() == keys[0]) slept = row.GetProperty("sleeping").GetBoolean();
        if (!slept || (await Read(keys[0])).GetProperty("url").GetString() != url + "0")
            throw new InvalidDataException("Missing dormant tab or wrong URL after restore.");
        foreach (var id in keys) await Run(new { operation = "close", tabId = id });
        Console.WriteLine($"Reclaimed and restored WebView2 across {count} logical tabs OK");
    }
}
