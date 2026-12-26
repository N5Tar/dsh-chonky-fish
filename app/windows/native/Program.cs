using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Windows;
using Microsoft.Web.WebView2.Core;
using Forms = System.Windows.Forms;

namespace ChonkyFish;

internal sealed partial class Program : Application
{
    [DllImport("kernel32.dll")]
    private static extern uint SetThreadExecutionState(uint flags);
    private const uint Continuous = 0x80000000, SystemRequired = 1;

    private bool smoke, exiting, startWorkbench;
    private string home = "";
    private DirectoryInfo? scratch;
    private Forms.NotifyIcon? tray;
    private Companion? host;
    private Panel? panel;
    private Appearance? appearance;
    private Welcome? welcome;
    private Workspace? workspace;
    private Pet? pet;
    private QuickChat? quick;
    private (string Id, string Text, long At)? pendingNotice;
    private long nextNotice;
    private static readonly List<Task> browserExits = new();

    internal static void TrackBrowser(CoreWebView2Environment environment)
    {
        var completion = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        environment.BrowserProcessExited += (_, _) => completion.TrySetResult();
        browserExits.Add(completion.Task);
    }

    [STAThread]
    public static int Main(string[] args)
    {
        if (args is ["--jev-probe"]) return JevWorker.Probe();
        if (args is ["--jev-worker", var directory]) return JevWorker.Run(directory, false);
        if (args is ["--jev-worker", var gpuDir, "gpu"]) return JevWorker.Run(gpuDir, true);
        var app = new Program
        {
            ShutdownMode = ShutdownMode.OnExplicitShutdown,
            smoke = args is ["--smoke-test"],
            startWorkbench = args is ["--workbench"]
        };
        if (args is ["--visual-preview"])
        {
            app.Startup += async (_, _) => await app.PreviewVisual();
            return app.Run();
        }
        app.Startup += async (_, _) => await app.Start();
        app.Exit += (_, _) =>
        {
            app.tray?.Dispose();
            app.host?.Dispose();
            SetThreadExecutionState(Continuous);
        };
        return app.Run();
    }

    private async Task Start()
    {
        try
        {
            var config = ShellConfig.Load();
            if (smoke)
            {
                Console.OutputEncoding = new UTF8Encoding(false);
                var path = Path.Join(Path.GetTempPath(), "ChonkyFish-smoke-" + Guid.NewGuid().ToString("N"));
                if (Path.Exists(path)) throw new IOException("测试目录冲突。");
                scratch = new DirectoryInfo(path);
            }
            // Node verifies the root (including aliases and DSH overlap) and
            // creates a private ACL before publishing PORT. Do not write early.
            home = scratch?.FullName ?? Path.Join(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), config.DataDir);
            host = new Companion(config, home);
            host.Available += DisplayNotice;
            host.Power += enabled => SetThreadExecutionState(Continuous | (enabled && !smoke ? SystemRequired : 0));
            host.LocaleChanged += (_, source) => Dispatcher.InvokeAsync(() =>
            {
                RebuildTrayMenu();
                panel?.ApplyLocale(source);
                pet?.ApplyLocale();
                if (source == "companion") workspace?.RefreshLocale();
            });
            host.Disconnected += () => Dispatcher.InvokeAsync(async () =>
            {
                if (exiting) return;
                panel?.Hide();
                if (!smoke) MessageBox.Show(
                    L("桌面服务已断开。请重新打开大肥鱼，未确认的消息不会自动重发。", "Desktop service disconnected. Reopen ChonkyFish; unconfirmed messages will not be resent."),
                    L("大肥鱼", "ChonkyFish"));
                await Quit(true);
            });
            await host.WaitUntilReady();
            var webData = Path.Join(home, config.WebDataDir);
            if (new DirectoryInfo(webData).LinkTarget != null) throw new InvalidDataException("浏览器资料目录不可用。");
            if (host.Has("appearance")) appearance = new Appearance(config.Appearance, home, smoke);
            welcome = new Welcome(config.Welcome, home, smoke, startWorkbench && host.Has("work"),
                () => host.Has("work"), () => host.CurrentLocale, OpenWorkspace);
            bool openWorkOnLaunch = !smoke && host.Has("work") &&
                (startWorkbench || (welcome.Completed && welcome.LastSurface == "work"));
            panel = new Panel(host, OpenWorkspace, appearance, welcome, smoke);
            MainWindow = panel;
            await panel.Initialize(webData, smoke, openWorkOnLaunch).WaitAsync(TimeSpan.FromMilliseconds(config.StartupTimeoutMs));
            if (exiting) return;
            if (host.Has("avatar"))
            {
                if (host.Has("quickChat"))
                    quick = new QuickChat(host, () => panel.Open("chat"), Pet.LoadFrame(config.Avatar.Frames[config.Avatar.IdleFrame]));
                pet = new Pet(host, () => panel.Open(), quick == null ? null : quick.Open);
            }
            SetupTray();
            if (!smoke)
            {
                if (openWorkOnLaunch) OpenWorkspace();
                if (!startWorkbench) pet?.Show();
                return;
            }
            if (pet == null || quick == null || !host.Has("work")) throw new InvalidDataException("默认插件未完整激活。");
            var motion = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
            host.Frame += value => motion.TrySetResult(value);
            pet.Opacity = 0;
            pet.Show();
            host.Send(new { type = "pet.motion", enabled = true });
            var index = await motion.Task.WaitAsync(TimeSpan.FromMilliseconds(config.StartupTimeoutMs));
            if ((uint)index >= (uint)config.Avatar.Frames.Length) throw new InvalidDataException("帧索引越界。");
            pet.Hide();
            Console.WriteLine($"Pet OK ({config.Avatar.Frames.Length} frames), native activation OK");
            workspace = CreateWorkspace();
            panel.ShowWorkspace(workspace);
            await workspace.SmokeAsync(panel).WaitAsync(TimeSpan.FromMilliseconds(config.StartupTimeoutMs));
            Console.WriteLine("Workspace OK");
            await Quit();
        }
        catch (Exception error)
        {
            if (smoke) Console.WriteLine(error);
            else if (!exiting)
            {
                var message = error is WebView2RuntimeNotFoundException
                    ? "缺少 Microsoft Edge WebView2 Runtime，请重新运行安装程序。"
                    : "无法启动大肥鱼。请检查是否已在运行、当前账户是否可以访问资料目录，以及安装文件是否完整。";
                MessageBox.Show(message, "大肥鱼", MessageBoxButton.OK, MessageBoxImage.Error);
            }
            await Quit(true);
        }
    }

    private string L(string zh, string en) => host?.IsEnglish == true ? en : zh;

    private Workspace CreateWorkspace()
    {
        var active = host!.Activated.Where(id => id.StartsWith("work.", StringComparison.Ordinal)).ToArray();
        var window = new Workspace(home, active, host.Origin, () => panel!.ShowCompanion(), smoke, appearance, welcome);
        window.Notice += RequestNotice;
        window.LocaleChanged += locale => host.UpdateLocale(locale, "work");
        return window;
    }

    // Only a random correlation ID travels to the companion. No project data or
    // message text is included, even in the final system notification.
    private bool CanNotify() => !smoke && !exiting && workspace is { IsActive: false } &&
        host?.Running == true && host.Has("workNotice") && host.Catalog.Plugins.Any(p => p.Id == "work.notice" && p.Enabled);

    private void RequestNotice(string kind)
    {
        var now = Environment.TickCount64;
        if (!CanNotify() || now < nextNotice) return;
        var requestId = Guid.NewGuid().ToString("N");
        var text = kind switch
        {
            "completed" => L("工作任务已完成。", "Task completed."),
            "failed" => L("工作任务未完成，请查看详情。", "Task did not finish. Open Workbench for details."),
            _ => L("工作台有一项请求等待确认。", "Workbench has a request awaiting your confirmation."),
        };
        pendingNotice = (requestId, text, now);
        host!.Send(new { type = "pet.availability", requestId });
    }

    private void DisplayNotice(string id)
    {
        if (pendingNotice is not { } item || id != item.Id || !CanNotify()) return;
        pendingNotice = null;
        var now = Environment.TickCount64;
        if (now - item.At > host!.Config.AvailabilityTimeoutMs || now < nextNotice) return;
        nextNotice = now + host.Config.NoticeCooldownMs;
        tray?.ShowBalloonTip(3000, L("大肥鱼工作台", "ChonkyFish Workbench"), item.Text, Forms.ToolTipIcon.Info);
    }

    private void OpenWorkspace()
    {
        if (exiting || host?.Running != true || !host.Has("work")) return;
        workspace ??= CreateWorkspace();
        panel!.ShowWorkspace(workspace);
    }

    private Forms.ContextMenuStrip BuildTrayMenu()
    {
        var menu = new Forms.ContextMenuStrip();
        menu.Items.Add(L("打开面板", "Open Panel"), null, (_, _) => panel!.Open());
        if (host!.Has("work")) menu.Items.Add(L("打开工作台", "Open Workbench"), null, (_, _) => OpenWorkspace());
        if (quick != null) menu.Items.Add(L("快速对话", "Quick Chat"), null, (_, _) => quick.Open());
        if (pet != null)
        {
            var toggle = menu.Items.Add(L("隐藏桌宠", "Hide Pet"), null, (_, _) => { if (pet.IsVisible) pet.Hide(); else pet.Show(); });
            menu.Opening += (_, _) => toggle.Text = pet.IsVisible ? L("隐藏桌宠", "Hide Pet") : L("显示桌宠", "Show Pet");
        }
        menu.Items.Add(new Forms.ToolStripSeparator());
        menu.Items.Add(L("插件管理…", "Plugins…"), null, (_, _) => panel!.Open("plugins"));
        menu.Items.Add(L("退出大肥鱼", "Quit ChonkyFish"), null, async (_, _) => await Quit());
        return menu;
    }

    private void RebuildTrayMenu()
    {
        if (tray == null) return;
        tray.Text = L("大肥鱼", "ChonkyFish");
        tray.ContextMenuStrip?.Dispose();
        tray.ContextMenuStrip = BuildTrayMenu();
    }

    private void SetupTray()
    {
        tray = new Forms.NotifyIcon
        {
            Text = L("大肥鱼", "ChonkyFish"),
            Icon = System.Drawing.Icon.ExtractAssociatedIcon(Environment.ProcessPath!) ?? System.Drawing.SystemIcons.Application,
            ContextMenuStrip = BuildTrayMenu(), Visible = !smoke
        };
        tray.MouseClick += (_, e) => { if (e.Button == Forms.MouseButtons.Left) panel!.Open(); };
        tray.BalloonTipClicked += (_, _) => OpenWorkspace();
    }

    private async Task Quit(bool failed = false)
    {
        if (exiting) return;
        if (!failed && workspace?.ConfirmStop() == false) return;
        exiting = true;
        if (workspace is Workspace window)
        {
            try { await window.ShutdownAsync(); }
            catch (Exception error)
            {
                if (smoke) Console.WriteLine(error);
                if (!smoke && !failed && MessageBox.Show(
                    L("工作台未能正常关闭，仍要退出吗？未保存的输入可能丢失。", "Workbench did not close cleanly. Quit anyway? Unsaved drafts may be lost."),
                    L("大肥鱼", "ChonkyFish"), MessageBoxButton.YesNo, MessageBoxImage.Warning, MessageBoxResult.No) != MessageBoxResult.Yes)
                {
                    exiting = false;
                    return;
                }
                failed = true;
            }
            window.Dispose();
        }
        tray?.Dispose();
        panel?.Shutdown();
        if (host != null)
        {
            if (!await host.ShutdownAsync()) failed = true;
            host.Dispose();
        }
        pet?.Close();
        quick?.Close();
        if (scratch != null)
        {
            // Wait for the two WebView2 browser processes to release their own
            // profiles before deleting the isolated smoke-test directory.
            if (host != null)
            {
                try { await Task.WhenAll(browserExits).WaitAsync(TimeSpan.FromMilliseconds(host.Config.ShutdownTimeoutMs)); }
                catch (TimeoutException) { Console.WriteLine("Waiting for WebView2 to release its temporary profile."); }
            }
            for (int i = 0; i < 40 && Directory.Exists(scratch.FullName); i++)
            {
                try { scratch.Delete(true); break; }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException)
                {
                    if (i == 39) Console.WriteLine(e.Message);
                    await Task.Delay(150);
                }
            }
            if (Directory.Exists(scratch.FullName)) { failed = true; Console.WriteLine("Temporary profile still in use."); }
            Console.WriteLine(failed ? "Windows smoke test FAILED" : "Windows smoke test OK, shutdown acknowledged");
        }
        Shutdown(failed ? 1 : 0);
    }
}
