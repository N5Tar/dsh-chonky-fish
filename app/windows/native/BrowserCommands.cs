using System;
using System.Collections.Generic;
using System.IO;
using System.Text.Json;
using System.Threading.Tasks;

namespace ChonkyFish;

internal sealed partial class Workspace
{
    private readonly Dictionary<string, TaskCompletionSource<JsonElement>> targets = new();

    private void CancelBrowserRequests()
    {
        foreach (var task in targets.Values) task.TrySetCanceled();
        targets.Clear();
    }

    private async Task<object> DispatchBrowserCommand(JsonElement frame)
    {
        if (browser == null || !browser.Automation || stopped || disconnected || shutdown != null)
            throw new InvalidDataException("Browser automation unavailable.");
        var id = frame.GetProperty("id").GetString()!;
        var pending = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        targets.Add(id, pending);
        try
        {
            var threadId = frame.GetProperty("threadId").GetString();
            var turnId = frame.GetProperty("turnId").GetString();
            var command = frame.GetProperty("command");
            Reply(new { type = "browser", id, threadId, turnId, command, foreground = IsVisible });
            var state = await pending.Task;
            if (!targets.ContainsKey(id)) throw new OperationCanceledException();
            return await browser.AutomateAsync(frame, state, () => targets.ContainsKey(id));
        }
        finally { targets.Remove(id); }
    }

    private async Task ForwardBrowserCommand(NativeProcess source, JsonElement frame)
    {
        var id = frame.GetProperty("id").GetString();
        var control = limits.GetProperty("browserControl");
        int ms = control.GetProperty("actionMs").GetInt32();
        if (frame.GetProperty("command").TryGetProperty("timeoutMs", out var requested) &&
            requested.TryGetInt32(out var custom) && custom > 0) ms = Math.Min(custom, control.GetProperty("timeoutMs").GetInt32());
        object result;
        try { result = await DispatchBrowserCommand(frame).WaitAsync(TimeSpan.FromMilliseconds(ms)); }
        catch (InvalidDataException e) { result = new { error = e.Message }; }
        catch (Exception) { result = new { error = "Browser operation failed or timed out. Check status before retrying." }; }
        if (id == null) return;
        if (targets.Remove(id, out var pending)) pending.TrySetCanceled();
        var bytes = JsonSerializer.SerializeToUtf8Bytes(result);
        if (bytes.Length > limits.GetProperty("maxImageBytes").GetInt32() * 3 / 2)
            bytes = JsonSerializer.SerializeToUtf8Bytes(new { error = "Browser result too large" });
        var data = Convert.ToBase64String(bytes);
        int size = limits.GetProperty("maxRequestBytes").GetInt32() / 2;
        for (int offset = 0; offset < data.Length; offset += size)
        {
            if (source != worker || stopped || disconnected) return;
            var part = data.Substring(offset, Math.Min(size, data.Length - offset));
            Write(JsonSerializer.Serialize(new { type = "browserResult", id, data = part, more = offset + size < data.Length }));
        }
    }
}
