using System;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;

namespace ChonkyFish;

// The lightweight composer uses the same conversation as the full panel. No
// conversation IDs, prompts, credentials or messages are stored by the shell.
internal sealed class QuickChat : Window
{
    private readonly HttpClient http = new(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false });
    private readonly Companion host;
    private readonly TextBox input = new()
    {
        AcceptsReturn = true, TextWrapping = TextWrapping.Wrap, FontSize = 15, MinLines = 2, MaxLines = 5,
        VerticalScrollBarVisibility = ScrollBarVisibility.Auto, BorderThickness = new Thickness(0),
        Background = Brushes.Transparent, Padding = new Thickness(10), VerticalContentAlignment = VerticalAlignment.Center,
    };
    private readonly TextBox reply = new()
    {
        IsReadOnly = true, BorderThickness = new Thickness(0), Background = Brushes.Transparent,
        TextWrapping = TextWrapping.Wrap, MaxHeight = 184, VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
        Margin = new Thickness(0, 13, 0, 15), FontSize = 14, Foreground = Brushes.DarkSlateGray,
        Text = "和鱼鱼说点什么吧。这里与面板里的悄悄话同步。"
    };
    private readonly Button send = new()
    {
        Content = "发送", Padding = new Thickness(19, 6, 19, 6), IsDefault = false,
        Background = new SolidColorBrush(Color.FromRgb(19, 104, 185)), Foreground = Brushes.White,
        BorderThickness = new Thickness(0), Cursor = Cursors.Hand, HorizontalAlignment = HorizontalAlignment.Right
    };

    public QuickChat(Companion host, Action openChat, ImageSource avatar)
    {
        this.host = host;
        Title = "大肥鱼 · 快速对话";
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        ResizeMode = ResizeMode.NoResize;
        Width = 405;
        SizeToContent = SizeToContent.Height;
        Topmost = true;
        ShowInTaskbar = false;
        FontFamily = new FontFamily("Microsoft YaHei UI");
        Background = Brushes.White;
        var header = new DockPanel();
        header.Children.Add(new Image { Width = 35, Height = 35, Source = avatar, Margin = new Thickness(0, 0, 8, 0) });
        header.Children.Add(new TextBlock
        {
            Text = "快速对话", VerticalAlignment = VerticalAlignment.Center,
            FontSize = 17, FontWeight = FontWeights.SemiBold
        });
        var panel = new Button
        {
            Content = "查看完整对话  ↗", Background = Brushes.Transparent, Foreground = Brushes.SteelBlue,
            HorizontalAlignment = HorizontalAlignment.Right, Cursor = Cursors.Hand, BorderThickness = new Thickness(0)
        };
        panel.Click += (_, _) => { Hide(); openChat(); };
        header.Children.Add(panel);
        var composer = new Border
        {
            Background = new SolidColorBrush(Color.FromRgb(244, 248, 253)), CornerRadius = new CornerRadius(8),
            BorderBrush = new SolidColorBrush(Color.FromRgb(221, 230, 242)), BorderThickness = new Thickness(1),
            Child = input
        };
        var footer = new DockPanel { Margin = new Thickness(0, 12, 0, 0) };
        footer.Children.Add(new TextBlock
        {
            Text = "Enter 发送   Shift + Enter 换行", Foreground = Brushes.SlateGray,
            VerticalAlignment = VerticalAlignment.Center, FontSize = 12
        });
        footer.Children.Add(send);
        Content = new StackPanel { Margin = new Thickness(18), Children = { header, reply, composer, footer } };
        Closing += (_, e) => { if (host.Running) { e.Cancel = true; Hide(); } };
        Closed += (_, _) => http.Dispose();
        send.Click += async (_, _) => await Submit();
        PreviewKeyDown += async (_, e) =>
        {
            if (e.Key == Key.Escape) { Hide(); e.Handled = true; }
            if (e.Key != Key.Enter || Keyboard.Modifiers != ModifierKeys.None || !input.IsKeyboardFocused) return;
            e.Handled = true;
            if (!e.IsRepeat) await Submit();
        };
    }

    public void Open()
    {
        Show();
        Activate();
        input.Focus();
    }

    private async System.Threading.Tasks.Task Submit()
    {
        string text = input.Text.Trim();
        if (text.Length == 0 || !send.IsEnabled || !host.Running) return;
        var json = JsonSerializer.SerializeToUtf8Bytes(new { text });
        if (json.Length > host.Config.Chat.MaxBodyBytes) { reply.Text = "消息太长，请分段发送。"; return; }
        send.IsEnabled = false;
        input.IsReadOnly = true;
        reply.Text = "鱼鱼正在想…";
        try
        {
            using var body = new ByteArrayContent(json);
            body.Headers.ContentType = new MediaTypeHeaderValue("application/json");
            using var response = await http.PostAsync(host.Origin + host.Config.Turn, body);
            using var doc = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync());
            var result = doc.RootElement;
            bool success = result.GetProperty("ok").GetBoolean();
            reply.Text = result.GetProperty(success ? "text" : "error").GetString();
            if (success) input.Clear();
            reply.ScrollToHome();
        }
        catch (Exception e) when (e is HttpRequestException or OperationCanceledException or JsonException or
            System.Collections.Generic.KeyNotFoundException or InvalidOperationException)
        {
            reply.Text = "暂时没有收到回复，请在完整对话中查看进度。";
        }
        finally
        {
            input.IsReadOnly = false;
            send.IsEnabled = true;
            if (IsActive) input.Focus();
        }
    }
}
