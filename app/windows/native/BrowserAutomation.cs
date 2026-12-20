using System;
using System.Collections.Generic;
using System.IO;
using System.Text.Json;
using System.Threading.Tasks;

namespace ChonkyFish;

internal sealed partial class WorkbenchBrowser
{
    public bool Automation { get; }
    private readonly JsonElement control;
    private readonly string pageScript;
    private readonly int maxImageBytes;
    private Tab? player;

    private static string? Text(JsonElement element, string name) =>
        element.TryGetProperty(name, out var field) && field.ValueKind == JsonValueKind.String ? field.GetString() : null;
    private static bool Yes(JsonElement element, string name) =>
        element.TryGetProperty(name, out var field) && field.ValueKind == JsonValueKind.True;

    private static void SetControl(Tab tab, JsonElement msg)
    {
        if (msg.TryGetProperty("idle", out var idle)) tab.Idle = idle.ValueKind == JsonValueKind.True;
        tab.LastUsed = Environment.TickCount64;
        if (Yes(msg, "release"))
        {
            tab.Idle = true;
            tab.ThreadId = tab.TurnId = null;
            tab.Revision++;
        }
        bool human = Text(msg, "owner") == "human";
        if (human) tab.Protected = true;
        if (tab.Human == human) return;
        tab.Human = human;
        tab.Generation++;
        tab.Revision++;
    }

    // The WebView2 debugging connection is local to this single controller.
    // Neither the page nor the tool receives a general protocol endpoint.
    private static async Task<JsonElement> Protocol(Tab tab, string method, object args)
    {
        string json = await tab.View.CoreWebView2.CallDevToolsProtocolMethodAsync(method, JsonSerializer.Serialize(args));
        return JsonSerializer.Deserialize<JsonElement>(json);
    }

    private async Task PrepareAsync(Tab tab, JsonElement msg, bool created)
    {
        var target = msg.GetProperty("target");
        var thread = Text(target, "threadId");
        var turn = Text(target, "turnId");
        if (string.IsNullOrEmpty(thread) || string.IsNullOrEmpty(turn) ||
            tab.ThreadId != null && (tab.ThreadId != thread || tab.TurnId != turn))
            throw new InvalidDataException("Work turn changed.");
        tab.ThreadId = thread;
        tab.TurnId = turn;
        if (Yes(target, "localPointer")) tab.LocalPointer = true;
        else EndLocalPointer(tab);
        tab.Generation = target.GetProperty("generation").GetInt32();
        tab.Human = Text(msg, "owner") == "human";
        if (tab.Human) tab.Protected = true;
        try { await tab.Ready; }
        catch { Close(tab); throw; }
        bool Current() => Live(tab) && tab.ThreadId == thread && tab.TurnId == turn && !tab.Human;
        if (!Current()) return;
        if (!created && Yes(msg, "navigate")) tab.View.CoreWebView2.Navigate(Address(msg));
        if (msg.TryGetProperty("source", out var viewport) && viewport.ValueKind == JsonValueKind.Object)
        {
            int width = viewport.GetProperty("width").GetInt32(), height = viewport.GetProperty("height").GetInt32();
            int min = control.GetProperty("minDimension").GetInt32(), max = control.GetProperty("maxDimension").GetInt32();
            if (width < min || height < min || width > max || height > max || width * height > control.GetProperty("maxArea").GetInt32())
                throw new InvalidDataException("Invalid browser viewport.");
            await Protocol(tab, "Emulation.setDeviceMetricsOverride", new { width, height, deviceScaleFactor = 1, mobile = false });
        }
        else await Protocol(tab, "Emulation.clearDeviceMetricsOverride", new {});
        if (!Current()) return;
        var scheme = Text(msg, "colorScheme");
        object[] features = scheme is "light" or "dark" ? [new { name = "prefers-color-scheme", value = scheme }] : [];
        await Protocol(tab, "Emulation.setEmulatedMedia", new { features });
    }

    // Retain JEV's pointer at rest. Restore ordinary action feedback as soon
    // as the main Agent takes this tab for its own operations.
    private static void EndLocalPointer(Tab tab)
    {
        if (!tab.LocalPointer) return;
        tab.LocalPointer = false;
        tab.Cursor?.Dispose();
        tab.Cursor = null;
    }

    // The separate world owns the snapshot map and pointer. Messages, host
    // objects, the companion origin and the workbench DOM remain unavailable.
    private const string Pointer = """
        globalThis.webkit = {messageHandlers:{agentPointer:{postMessage({x,y,phase}){
          const dot=document.createElement('span');
          dot.setAttribute('aria-hidden','true');
          dot.style.cssText='position:fixed!important;pointer-events:none!important;z-index:2147483647!important;'+
            'width:14px;height:14px;border:2px solid white;border-radius:50%;box-shadow:0 1px 7px #0005;'+
            'left:'+(x-7)+'px;top:'+(y-7)+'px;background:'+(phase==='click'?'#f58220':'#1677ff');
          document.documentElement.append(dot);
          dot.animate([{opacity:1},{opacity:0}],{duration:750}).finished.then(()=>dot.remove(),()=>dot.remove());
        }}}};
        """;

    // Resolve a ref inside the same isolated world used by the action. The child
    // cursor stays on the WebView host across document and loading transitions.
    private static async Task ShowTarget(Tab tab, JsonElement command, Action check)
    {
        string? locator = Text(command, "locator");
        if (locator == null || !locator.StartsWith("aria-ref=", StringComparison.Ordinal) || !tab.World.HasValue)
            throw new InvalidDataException("Missing target reference.");
        const string locate = """
        ref => {
          const el = globalThis.fishReferences?.refs.get(ref);
          if (!el?.isConnected || !el.getClientRects().length) return null;
          el.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
          const r = el.getBoundingClientRect();
          let v = el.ownerDocument.defaultView;
          let x = (Math.max(0,r.left)+Math.min(v.innerWidth,r.right))/2;
          let y = (Math.max(0,r.top)+Math.min(v.innerHeight,r.bottom))/2;
          for (let f=v.frameElement; f; f=f.ownerDocument.defaultView.frameElement) {
            const b=f.getBoundingClientRect();
            x=b.left+(f.clientLeft+x)*b.width/f.offsetWidth;
            y=b.top+(f.clientTop+y)*b.height/f.offsetHeight;
          }
          return {x,y};
        }
        """;
        var position = await Protocol(tab,"Runtime.evaluate",new {
            expression = "(" + locate + ")(" + JsonSerializer.Serialize(locator[9..]) + ")",
            contextId = tab.World.Value, returnByValue = true
        });
        check();
        if (!position.GetProperty("result").TryGetProperty("value",out var point) ||
            point.ValueKind != JsonValueKind.Object)
            throw new InvalidDataException("Stale reference. Take a fresh snapshot.");
        if (tab.Cursor == null) return;
        tab.Cursor.Move(point.GetProperty("x").GetDouble(),point.GetProperty("y").GetDouble(),true);
        await Task.Delay(210);
        check();
    }

    private async Task<object> ChooseUpload(Tab tab, JsonElement command, Action check)
    {
        var locator = Text(command, "locator");
        if (tab.World == null || locator == null || !locator.StartsWith("aria-ref=", StringComparison.Ordinal))
            throw new InvalidDataException("Take a fresh snapshot of the file input.");
        var origin = new Uri(tab.View.CoreWebView2.Source).GetLeftPart(UriPartial.Authority);
        // Only a top-level, visible file input from this snapshot. Neither
        // command data nor a website can provide a path or set an initial file.
        var expression = "(()=>{const r=globalThis.fishReferences;const el=r?.refs.get(" +
            JsonSerializer.Serialize(locator[9..]) + ");return r?.generation===" + tab.Generation +
            "&&el?.ownerDocument===document&&el.isConnected&&el.matches('input[type=file]:enabled')" +
            "&&!el.webkitdirectory&&el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden'?el:null})()";
        var found = await Protocol(tab, "Runtime.evaluate", new { expression, contextId = tab.World.Value });
        var objectId = Text(found.GetProperty("result"), "objectId") ??
            throw new InvalidDataException("Choose a visible file input in the main document.");
        try
        {
            void ConfirmTarget()
            {
                check();
                if (smoke != null || !tab.View.IsVisible || System.Windows.Window.GetWindow(root)?.IsActive != true ||
                    origin != new Uri(tab.View.CoreWebView2.Source).GetLeftPart(UriPartial.Authority))
                    throw new InvalidDataException("Bring the target tab to the foreground before uploading.");
            }
            ConfirmTarget();
            var picker = new Microsoft.Win32.OpenFileDialog {
                Title = "选择文件并允许上传至 " + origin, CheckFileExists = true, Multiselect = false, AddToRecent = false
            };
            if (picker.ShowDialog(System.Windows.Window.GetWindow(root)) != true)
                throw new InvalidDataException("File selection cancelled.");
            ConfirmTarget();
            if (!Path.IsPathFullyQualified(picker.FileName) || picker.FileName.StartsWith(@"\\") ||
                new FileInfo(picker.FileName).LinkTarget != null)
                throw new InvalidDataException("Choose a local file.");
            await Protocol(tab, "DOM.setFileInputFiles", new { objectId, files = new[] { picker.FileName } });
            check();
            return new { tabId = Text(command, "tabId") ?? tab.Id, done = true };
        }
        finally
        {
            if (Live(tab) && tab.World.HasValue)
                try { await Protocol(tab, "Runtime.releaseObject", new { objectId }); }
                catch (Exception) { /* Navigation also frees the remote object. */ }
        }
    }

    public async Task<object> AutomateAsync(JsonElement frame, JsonElement state, Func<bool> current)
    {
        // Only the trusted inspector maps a page handle to a reusable WebView.
        var key = state.ValueKind == JsonValueKind.Object ? Text(state, "slot") ?? Text(state, "tabId") : null;
        var tab = key == null ? null : tabs.GetValueOrDefault(key);
        if (tab != null) tab.InFlight++;
        try { return await ExecuteAsync(frame, state, current); }
        finally { if (tab != null) tab.InFlight--; }
    }

    private async Task<object> ExecuteAsync(JsonElement frame, JsonElement state, Func<bool> current)
    {
        var command = frame.GetProperty("command");
        var operation = Text(command, "operation");
        if (state.ValueKind != JsonValueKind.Object || !Automation || !current())
            throw new InvalidDataException("Browser operation unavailable.");
        if (state.TryGetProperty("error", out _) || Yes(state, "pending") || operation is "status" or "open" or
            "navigate" or "resize" or "set_appearance" or "close") return state;
        string? key = Text(state, "tabId");
        if (key == null || !tabs.TryGetValue(Text(state, "slot") ?? key, out var tab) || !Live(tab) ||
            tab.ThreadId != Text(frame, "threadId") || tab.TurnId != Text(frame, "turnId") ||
            Text(command, "tabId") is string expected && expected != key)
            throw new InvalidDataException("Browser tab or work turn changed.");
        var owner = state.GetProperty("control");
        if (operation == "handoff") { SetControl(tab, owner); return state; }
        int revision = tab.Revision;
        void Check()
        {
            if (!current() || !Live(tab) || tab.Revision != revision ||
                tab.Generation != owner.GetProperty("generation").GetInt32() ||
                !Allowed(tab.View.CoreWebView2.Source) ||
                (tab.Human || Text(owner, "owner") == "human") && operation is not ("snapshot" or "wait_for"))
                throw new InvalidDataException("Tab or control changed. Take a fresh snapshot.");
        }
        Check();
        if (tab.Loading) return new { tabId = key, pending = true };
        tab.Idle = false;
        tab.LastUsed = Environment.TickCount64;
        if (operation == "evaluate" || (operation == "act" && !Yes(command, "localSearch") &&
            Text(command,"action") is "type" or "select" or "upload" or "drag")) tab.Protected = true;
        var view = tab.View.CoreWebView2;
        if (operation == "act")
        {
            if (!Yes(command, "localSearch")) EndLocalPointer(tab);
            switch (Text(command, "action"))
            {
                case "back" when view.CanGoBack: view.GoBack(); return new { tabId = key, done = true };
                case "forward" when view.CanGoForward: view.GoForward(); return new { tabId = key, done = true };
                case "reload": view.Reload(); return new { tabId = key, done = true };
                case "back" or "forward": throw new InvalidDataException("Unsupported browser action.");
                case "upload": return await ChooseUpload(tab, command, Check);
            }
        }
        if (operation is not ("act" or "snapshot" or "wait_for" or "evaluate"))
            throw new InvalidDataException("Unsupported browser operation.");
        if (!tab.World.HasValue)
        {
            var tree = await Protocol(tab, "Page.getFrameTree", new {});
            Check();
            var frameId = tree.GetProperty("frameTree").GetProperty("frame").GetProperty("id").GetString();
            var world = await Protocol(tab, "Page.createIsolatedWorld", new { frameId, worldName = "ChonkyFish" });
            Check();
            tab.World = world.GetProperty("executionContextId").GetInt32();
        }
        if (Yes(command,"localControls"))
        {
            tab.LocalPointer = true;
            if (tab.View.IsVisible) { tab.Cursor ??= new BrowserCursor(tab.View); tab.Cursor.Refresh(); }
        }
        if (operation == "act" && Yes(command, "localSearch"))
        {
            await ShowTarget(tab, command, Check);
            if (Text(command,"action") == "hover") return new { tabId = key, done = true };
        }
        // An explicit evaluate runs only in the unprivileged website, never
        // in the isolated world that owns element references.
        bool evaluate = operation == "evaluate";
        var script = evaluate ? Text(command, "expression") : null;
        if (evaluate && string.IsNullOrWhiteSpace(script)) throw new InvalidDataException("Expected a page expression.");
        var expression = evaluate ? "(async()=>({value:await (\n" + script + "\n)??null}))()"
            : (tab.LocalPointer
                ? "globalThis.webkit = {messageHandlers:{agentPointer:{postMessage(){}}}};"
                : Pointer) + "\n(\n" + pageScript + "\n)(" + command.GetRawText() + "," + control.GetRawText() + "," + tab.Generation + ")";
        var args = new Dictionary<string, object> { ["expression"] = expression, ["awaitPromise"] = true,
            ["returnByValue"] = true, ["timeout"] = control.GetProperty("actionMs").GetInt32() };
        if (!evaluate) args["contextId"] = tab.World.Value;
        // Compact floating previews can collapse a site's navigation. One
        // read-only observation may borrow desktop metrics. Never retain the
        // override or use its element references after restoring the preview.
        bool desktop = operation == "snapshot" && Yes(command, "localControls") && Yes(command, "localDesktop") &&
            !tab.Human && Text(state.GetProperty("viewportSetting"), "mode") == "fill";
        JsonElement result;
        try
        {
            if (desktop)
            {
                await Protocol(tab, "Emulation.setDeviceMetricsOverride",
                    new { width = 1280, height = 900, deviceScaleFactor = 1, mobile = false });
                await Task.Delay(100);
                Check();
                if (tab.Human) throw new InvalidDataException("User has control.");
            }
            result = await Protocol(tab, "Runtime.evaluate", args);
        }
        finally
        {
            if (desktop && Live(tab)) await Protocol(tab, "Emulation.clearDeviceMetricsOverride", new {});
        }
        Check();
        if (result.TryGetProperty("exceptionDetails", out var details))
        {
            var message = details.TryGetProperty("exception", out var error) ? Text(error, "description") : null;
            throw new InvalidDataException(message?.Split('\n')[0] ?? "Browser script failed.");
        }
        var answer = result.GetProperty("result").GetProperty("value");
        var response = state.Deserialize<Dictionary<string, object>>()!;
        foreach (var pair in answer.EnumerateObject()) response[pair.Name] = pair.Value;
        if (operation == "snapshot" && Yes(command, "includeImage"))
        {
            var shot = await Protocol(tab, "Page.captureScreenshot", new { format = "png", fromSurface = true });
            Check();
            var png = shot.GetProperty("data").GetString()!;
            if (png.Length > (maxImageBytes + 2) / 3 * 4) throw new InvalidDataException("Browser screenshot too large.");
            response["png"] = png;
        }
        return response;
    }
}
