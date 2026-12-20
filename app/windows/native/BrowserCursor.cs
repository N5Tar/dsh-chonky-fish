using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Runtime.InteropServices;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Wpf;

namespace ChonkyFish;

// WebView2 is an HWND island. This transparent child belongs to that island,
// so its clipping, visibility and stacking cannot escape to another app.
internal sealed class BrowserCursor : IDisposable
{
    private readonly WebView2 view;
    private readonly DispatcherTimer timer;
    private nint window;
    private bool disposed;
    private double x = 34, y = 34, startX, startY, goalX = 34, goalY = 34;
    private long began, duration, clickUntil;
    private (int width, int height, bool left, bool up, bool click) image;
    private const int Width = 80, Height = 56, Tip = 11;

    public BrowserCursor(WebView2 view)
    {
        this.view = view;
        timer = new DispatcherTimer(DispatcherPriority.Render, view.Dispatcher);
        timer.Tick += Tick;
        view.IsVisibleChanged += VisibilityChanged;
        view.SizeChanged += SizeChanged;
        Refresh();
    }

    public void Move(double x, double y, bool click)
    {
        if (disposed || !double.IsFinite(x) || !double.IsFinite(y)) return;
        if (Math.Abs(goalX - x) + Math.Abs(goalY - y) > 0.5)
        {
            startX = this.x;
            startY = this.y;
            goalX = x;
            goalY = y;
            began = Environment.TickCount64;
            duration = (long)Math.Clamp(95 + 0.17 * (Math.Abs(goalX - startX) + Math.Abs(goalY - startY)), 100, 280);
            clickUntil = 0;
        }
        if (click) clickUntil = Math.Max(Environment.TickCount64, began + duration) + 360;
        Refresh();
    }

    private void VisibilityChanged(object sender, System.Windows.DependencyPropertyChangedEventArgs e) => Refresh();
    private void SizeChanged(object sender, System.Windows.SizeChangedEventArgs e) => Refresh();
    private void Tick(object? sender, EventArgs e) => Refresh();

    public void Refresh()
    {
        if (disposed) return;
        var host = view.Handle;
        if (window != 0 && (host == 0 || GetParent(window) != host)) Release();
        if (!view.IsVisible || host == 0)
        {
            timer.Stop();
            if (window != 0) ShowWindow(window, 0);
            return;
        }
        var now = Environment.TickCount64;
        var progress = duration == 0 ? 1 : Math.Clamp((now - began) / (double)duration, 0, 1);
        var ease = progress * progress * (3 - 2 * progress);
        x = startX + (goalX - startX) * ease;
        y = startY + (goalY - startY) * ease;
        var click = progress >= 1 && now < clickUntil;
        // Keep the arrow above replacement renderer children after navigation.
        timer.Interval = TimeSpan.FromMilliseconds(progress < 1 ? 16 : click ? 40 : 280);
        timer.Start();
        if (IsIconic(GetAncestor(host, 2)) || !GetClientRect(host, out var bounds) || bounds.Right < 1 || bounds.Bottom < 1)
        {
            if (window != 0) ShowWindow(window, 0);
            return;
        }
        if (window == 0)
        {
            const uint child = 0x40000000, disabled = 0x08000000;
            const uint layered = 0x80000, transparent = 0x20, noActivate = 0x08000000;
            window = CreateWindowExW(layered | transparent | noActivate, "STATIC", "", child | disabled,
                0, 0, 1, 1, host, 0, 0, 0);
            if (window == 0) return;
        }

        double scale = Math.Max(1, GetDpiForWindow(host) / 96.0);
        var width = (int)Math.Ceiling(Width * scale);
        var height = (int)Math.Ceiling(Height * scale);
        double zoom = view.CoreWebView2 == null ? 1 : view.ZoomFactor;
        var px = Math.Clamp(x * scale * zoom, 0, bounds.Right - 1);
        var py = Math.Clamp(y * scale * zoom, 0, bounds.Bottom - 1);
        var left = px + width - Tip * scale > bounds.Right;
        var up = py + height - Tip * scale > bounds.Bottom;
        var next = (width, height, left, up, click);
        if (image != next)
        {
            if (!Paint(width, height, scale, left, up, click)) return;
            image = next;
        }
        int offsetX = (int)Math.Round(px - (left ? Width - Tip : Tip) * scale);
        int offsetY = (int)Math.Round(py - (up ? Height - Tip : Tip) * scale);
        const uint noSize = 1, noActivateFlag = 16, show = 64;
        SetWindowPos(window, 0, Math.Clamp(offsetX, 0, Math.Max(0, bounds.Right - width)),
            Math.Clamp(offsetY, 0, Math.Max(0, bounds.Bottom - height)), 0, 0, noSize | noActivateFlag | show);
    }

    private bool Paint(int width, int height, double scale, bool left, bool up, bool click)
    {
        using var bitmap = new Bitmap(width, height, PixelFormat.Format32bppPArgb);
        using (var g = Graphics.FromImage(bitmap))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
            g.ScaleTransform((float)scale, (float)scale);
            using var color = new SolidBrush(click ? Color.FromArgb(235, 90, 4) : Color.FromArgb(0, 101, 235));
            using var edge = new Pen(Color.White, 2.2f) { LineJoin = LineJoin.Round };
            using var shadow = new Pen(Color.FromArgb(96, 2, 30, 67), 4.5f) { LineJoin = LineJoin.Round };
            var original = g.Save();
            g.TranslateTransform(left ? Width : 0, up ? Height : 0);
            g.ScaleTransform(left ? -1 : 1, up ? -1 : 1);
            if (click)
            {
                using var ring = new Pen(color, 2.5f);
                g.DrawEllipse(edge, 1, 1, 20, 20);
                g.DrawEllipse(ring, 3, 3, 16, 16);
            }
            PointF[] arrow = [new(Tip, Tip), new(14, 39), new(20, 33), new(26, 45),
                new(32, 42), new(26, 30), new(35, 29)];
            g.DrawPolygon(shadow, arrow);
            g.FillPolygon(color, arrow);
            g.DrawPolygon(edge, arrow);
            g.Restore(original);

            float bx = left ? 4 : 36, by = up ? 6 : 30;
            using var badge = new GraphicsPath();
            badge.AddArc(bx, by, 20, 20, 90, 180);
            badge.AddArc(bx + 20, by, 20, 20, 270, 180);
            badge.CloseFigure();
            g.DrawPath(shadow, badge);
            g.FillPath(color, badge);
            g.DrawPath(edge, badge);
            using var font = new Font("Segoe UI", 11, FontStyle.Bold, GraphicsUnit.Pixel);
            using var center = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
            g.DrawString("JEV", font, Brushes.White, new RectangleF(bx, by, 40, 20), center);
        }
        var dc = CreateCompatibleDC(0);
        if (dc == 0) return false;
        nint handle = 0, old = 0;
        try
        {
            handle = bitmap.GetHbitmap(Color.FromArgb(0));
            old = SelectObject(dc, handle);
            var size = new Size(width, height);
            var origin = Point.Empty;
            uint blend = 0x01ff0000; // AC_SRC_OVER, alpha 255, AC_SRC_ALPHA
            return UpdateLayeredWindow(window, 0, 0, ref size, dc, ref origin, 0, ref blend, 2);
        }
        finally
        {
            if (old != 0) SelectObject(dc, old);
            if (handle != 0) DeleteObject(handle);
            DeleteDC(dc);
        }
    }

    private void Release()
    {
        if (window != 0 && GetParent(window) == view.Handle) DestroyWindow(window);
        window = 0;
        image = default;
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        timer.Stop();
        timer.Tick -= Tick;
        view.SizeChanged -= SizeChanged;
        view.IsVisibleChanged -= VisibilityChanged;
        Release();
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern nint CreateWindowExW(uint ex, string name, string title, uint style, int x, int y,
        int width, int height, nint parent, nint menu, nint instance, nint param);
    [DllImport("user32.dll")] private static extern bool DestroyWindow(nint hwnd);
    [DllImport("user32.dll")] private static extern nint GetParent(nint hwnd);
    [DllImport("user32.dll")] private static extern nint GetAncestor(nint hwnd, uint flags);
    [DllImport("user32.dll")] private static extern bool IsIconic(nint hwnd);
    [DllImport("user32.dll")] private static extern bool GetClientRect(nint hwnd, out Rect rect);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(nint hwnd);
    [DllImport("user32.dll")] private static extern bool ShowWindow(nint hwnd, int command);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(nint hwnd, nint after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] private static extern bool UpdateLayeredWindow(nint hwnd, nint dst, nint position,
        ref Size dimensions, nint src, ref Point origin, uint key, ref uint blend, uint flags);
    [DllImport("gdi32.dll")] private static extern nint CreateCompatibleDC(nint hdc);
    [DllImport("gdi32.dll")] private static extern nint SelectObject(nint hdc, nint obj);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(nint obj);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(nint hdc);
}
