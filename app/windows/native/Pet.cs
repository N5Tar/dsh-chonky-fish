using System;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Effects;
using System.Windows.Media.Imaging;
using Microsoft.Win32;
using Screen = System.Windows.Forms.Screen;

namespace ChonkyFish;

internal sealed class Pet : Window
{
    private readonly Companion host;
    private readonly Action openPanel;
    private readonly Action? quickChatAction;
    private readonly Image image = new() { Stretch = Stretch.Uniform, Margin = new Thickness(0, 12, 0, 0) };
    private readonly BitmapImage[] frames;
    private Point? press;
    private bool moving;

    public static BitmapImage LoadFrame(Frame frame)
    {
        var path = Path.Join(AppContext.BaseDirectory, "resources", "assets", "avatar", "random", frame.File);
        var bitmap = new BitmapImage();
        bitmap.BeginInit();
        bitmap.CacheOption = BitmapCacheOption.OnLoad;
        bitmap.UriSource = new Uri(path);
        bitmap.EndInit();
        bitmap.Freeze();
        return bitmap;
    }

    private string L(string zh, string en) => host.IsEnglish ? en : zh;

    public void ApplyLocale()
    {
        Title = L("大肥鱼", "ChonkyFish");
        var menu = new ContextMenu();
        void Add(string label, Action action)
        {
            var item = new MenuItem { Header = label };
            item.Click += (_, _) => action();
            menu.Items.Add(item);
        }
        Add(L("打开面板", "Open Panel"), openPanel);
        if (quickChatAction != null) Add(L("快速对话", "Quick Chat"), quickChatAction);
        Add(L("隐藏桌宠", "Hide Pet"), Hide);
        ContextMenu = menu;
    }

    public Pet(Companion host, Action open, Action? quickChat)
    {
        this.host = host;
        openPanel = open;
        quickChatAction = quickChat;
        Title = L("大肥鱼", "ChonkyFish");
        Width = 150;
        Height = 168;
        WindowStyle = WindowStyle.None;
        ResizeMode = ResizeMode.NoResize;
        AllowsTransparency = true;
        Background = Brushes.Transparent;
        Topmost = true;
        ShowActivated = false;
        ShowInTaskbar = false;
        Left = SystemParameters.WorkArea.Right - Width - 36;
        Top = SystemParameters.WorkArea.Bottom - Height - 36;
        frames = host.Config.Avatar.Frames.Select(LoadFrame).ToArray();
        SetFrame(host.Config.Avatar.IdleFrame);
        image.Cursor = Cursors.Hand;
        image.MouseLeftButtonDown += (_, e) => press = e.GetPosition(this);
        image.MouseLeftButtonUp += (_, _) =>
        {
            if (press == null) return;
            press = null;
            open();
        };
        image.MouseMove += (_, e) =>
        {
            if (press is not Point anchor || e.LeftButton != MouseButtonState.Pressed) return;
            Vector delta = e.GetPosition(this) - anchor;
            if (Math.Abs(delta.X) < SystemParameters.MinimumHorizontalDragDistance &&
                Math.Abs(delta.Y) < SystemParameters.MinimumVerticalDragDistance) return;
            press = null;
            if (Mouse.LeftButton == MouseButtonState.Pressed) DragMove();
            Clamp();
        };
        MouseLeave += (_, _) => press = null;
        var actions = new StackPanel
        {
            Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right,
            VerticalAlignment = VerticalAlignment.Top, Visibility = Visibility.Hidden
        };
        if (quickChat != null) actions.Children.Add(IconButton("\uE8BD", L("快速对话", "Quick Chat"), quickChat));
        actions.Children.Add(IconButton("\uE711", L("隐藏桌宠，可从托盘再次显示", "Hide pet (restore from tray)"), Hide));
        MouseEnter += (_, _) => actions.Visibility = Visibility.Visible;
        MouseLeave += (_, _) => actions.Visibility = Visibility.Hidden;
        Content = new Grid { Children = { image, actions } };
        ApplyLocale();
        host.Frame += SetFrame;
        IsVisibleChanged += (_, _) => Motion();
        Loaded += (_, _) => Clamp();
        SystemParameters.StaticPropertyChanged += OnPreference;
        SystemEvents.DisplaySettingsChanged += OnDisplay;
        Closing += (_, e) => { if (host.Running) { e.Cancel = true; Hide(); } };
        Closed += (_, _) =>
        {
            host.Frame -= SetFrame;
            SystemParameters.StaticPropertyChanged -= OnPreference;
            SystemEvents.DisplaySettingsChanged -= OnDisplay;
        };
    }

    private static UIElement IconButton(string glyph, string label, Action action)
    {
        var button = new Border
        {
            Width = 26, Height = 26, CornerRadius = new CornerRadius(13), Margin = new Thickness(3),
            Background = Brushes.White, ToolTip = label, Cursor = Cursors.Hand,
            Effect = new DropShadowEffect { BlurRadius = 7, ShadowDepth = 1, Opacity = .2 },
            Child = new TextBlock
            {
                Text = glyph, FontFamily = new FontFamily("Segoe MDL2 Assets"), FontSize = 12,
                Foreground = new SolidColorBrush(Color.FromRgb(26, 91, 157)),
                HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center,
            }
        };
        button.MouseLeftButtonUp += (_, e) => { e.Handled = true; action(); };
        return button;
    }

    private void SetFrame(int index)
    {
        if ((uint)index < (uint)frames.Length && (moving || index == host.Config.Avatar.IdleFrame))
            image.Source = frames[index];
    }

    private void Motion()
    {
        var enabled = IsVisible && SystemParameters.ClientAreaAnimation;
        if (enabled == moving) return;
        moving = enabled;
        if (!enabled) SetFrame(host.Config.Avatar.IdleFrame);
        host.Send(new { type = "pet.motion", enabled });
    }

    private void OnPreference(object? sender, PropertyChangedEventArgs e) => Dispatcher.InvokeAsync(Motion);
    private void OnDisplay(object? sender, EventArgs e) => Dispatcher.InvokeAsync(Clamp);

    [StructLayout(LayoutKind.Sequential)]
    private struct Bounds { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(nint hwnd, out Bounds bounds);
    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(nint hwnd, nint after, int x, int y, int cx, int cy, uint flags);

    // Both the virtual desktop and the work area are physical pixels. WPF DIPs
    // from one monitor cannot be applied to another with a different scale.
    private void Clamp()
    {
        if (!IsVisible) return;
        var hwnd = new WindowInteropHelper(this).Handle;
        if (!GetWindowRect(hwnd, out var b)) return;
        var area = Screen.FromHandle(hwnd).WorkingArea;
        int x = Math.Clamp(b.Left, area.Left, Math.Max(area.Left, area.Right - (b.Right - b.Left)));
        int y = Math.Clamp(b.Top, area.Top, Math.Max(area.Top, area.Bottom - (b.Bottom - b.Top)));
        if (x != b.Left || y != b.Top) SetWindowPos(hwnd, 0, x, y, 0, 0, 0x15); // no size, z-order or activation changes
    }
}
