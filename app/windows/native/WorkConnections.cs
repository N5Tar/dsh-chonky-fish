using System;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;

namespace ChonkyFish;

internal sealed partial class Workspace
{
    private readonly HttpClient? connections;

    private HttpClient CreateSettingsClient(string origin)
    {
        var address = new Uri(origin);
        if (address.Scheme != Uri.UriSchemeHttp || address.Host != "127.0.0.1" || address.AbsolutePath != "/")
            throw new InvalidOperationException("无效的本机工作台服务地址。");
        return new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false, UseProxy = false }) {
            BaseAddress = address, Timeout = TimeSpan.FromSeconds(Math.Max(limits.GetProperty("mcpTimeout").GetInt32(), limits.GetProperty("cuaTimeout").GetInt32())),
            MaxResponseContentBufferSize = limits.GetProperty("maxResponseBytes").GetInt32(),
        };
    }

    // Only the host supplies the origin, HTTP method, route and work scope.
    private async Task RequestConnectionAsync(string type, string requestId, JsonElement request)
    {
        try
        {
            if (request.GetProperty("action").GetString() is not string action ||
                !limits.GetProperty(type + "Routes").TryGetProperty(action, out var route) ||
                request.GetProperty("input") is not { ValueKind: JsonValueKind.Object } input)
                throw new JsonException();
            using var message = new HttpRequestMessage(new HttpMethod(route[0].GetString()!), route[1].GetString()!);
            if (message.Method != HttpMethod.Get)
            {
                var json = input.GetRawText();
                if (Encoding.UTF8.GetByteCount(json) > limits.GetProperty(type + "RequestBytes").GetInt32())
                    throw new JsonException();
                message.Content = new StringContent(json, Encoding.UTF8, "application/json");
            }
            using var response = await connections!.SendAsync(message);
            var data = JsonSerializer.Deserialize<JsonElement>(await response.Content.ReadAsByteArrayAsync());
            if (data.ValueKind != JsonValueKind.Object) throw new JsonException();
            Reply(new { requestId, ok = true, data });
        }
        catch (Exception error) when (error is HttpRequestException or OperationCanceledException or
            InvalidOperationException or JsonException or System.Collections.Generic.KeyNotFoundException)
        { Reply(new { requestId, ok = false, error = type == "mcp" ? "MCP 服务管理暂不可用。" : "桌面操控服务暂不可用。" }); }
    }
}
