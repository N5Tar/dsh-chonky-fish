#import <Cocoa/Cocoa.h>
#import "PetHostProcess.h"
#import "PetBuildConfig.h"
#import "PetPowerGuard.h"
#import "PetBubbleController.h"
#import "PetView.h"
#import "PetMenu.h"
#import "PanelWelcome.h"
#import "WorkWindow.h"
#import "WorkHostProcess.h"

extern NSRect PetFrame(NSRect visible, BOOL hidden);
extern id PetPanelCreate(NSRect frame);

@interface PetApp : NSObject <NSApplicationDelegate, NSMenuDelegate>
@end

static NSString *PetL(NSString *zh, NSString *en) {
    return PetHostProcess.shared.isEnglish ? en : zh;
}

static void PetInstallMainMenu(void) {
    NSMenu *mainMenu = [[NSMenu alloc] init];

    NSMenuItem *appItem = [[NSMenuItem alloc] init];
    NSMenu *appMenu = [[NSMenu alloc] initWithTitle:PetL(@"大肥鱼", @"ChonkyFish")];
    [appMenu addItemWithTitle:PetL(@"退出大肥鱼", @"Quit ChonkyFish") action:@selector(terminate:) keyEquivalent:@"q"];
    appItem.submenu = appMenu;
    [mainMenu addItem:appItem];

    NSMenuItem *editItem = [[NSMenuItem alloc] init];
    NSMenu *editMenu = [[NSMenu alloc] initWithTitle:PetL(@"编辑", @"Edit")];
    [editMenu addItemWithTitle:PetL(@"撤销", @"Undo") action:@selector(undo:) keyEquivalent:@"z"];
    NSMenuItem *redo = [editMenu addItemWithTitle:PetL(@"重做", @"Redo") action:@selector(redo:) keyEquivalent:@"z"];
    redo.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
    [editMenu addItem:[NSMenuItem separatorItem]];
    [editMenu addItemWithTitle:PetL(@"剪切", @"Cut") action:@selector(cut:) keyEquivalent:@"x"];
    [editMenu addItemWithTitle:PetL(@"拷贝", @"Copy") action:@selector(copy:) keyEquivalent:@"c"];
    [editMenu addItemWithTitle:PetL(@"粘贴", @"Paste") action:@selector(paste:) keyEquivalent:@"v"];
    [editMenu addItemWithTitle:PetL(@"全选", @"Select All") action:@selector(selectAll:) keyEquivalent:@"a"];
    editItem.submenu = editMenu;
    [mainMenu addItem:editItem];

    NSMenuItem *windowItem = [[NSMenuItem alloc] init];
    NSMenu *windowMenu = [[NSMenu alloc] initWithTitle:PetL(@"窗口", @"Window")];
    [windowMenu addItemWithTitle:PetL(@"关闭窗口", @"Close Window") action:@selector(performClose:) keyEquivalent:@"w"];
    [windowMenu addItemWithTitle:PetL(@"最小化", @"Minimize") action:@selector(performMiniaturize:) keyEquivalent:@"m"];
    windowItem.submenu = windowMenu;
    [mainMenu addItem:windowItem];

    NSApp.mainMenu = mainMenu;
}

@implementation PetApp {
    id _panel;
    PetView *_view;
    PetBubbleController *_bubbleController;
    NSStatusItem *_status;
    NSMenuItem *_preventSleepItem;
}

- (void)syncPreventSleepMenuState {
    if (!_preventSleepItem) return;
    _preventSleepItem.state = [PetPowerGuard.shared preventIdleSleep] ? NSControlStateValueOn : NSControlStateValueOff;
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    PetInstallMainMenu();
    _status = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
    NSURL *icon = [NSBundle.mainBundle URLForResource:@"MenuIcon" withExtension:@"png"];
    NSImage *image = [[NSImage alloc] initWithContentsOfURL:icon];
    image.size = NSMakeSize(18, 18);
    _status.button.image = image;
    _status.button.title = @"鱼";
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    [center addObserver:self selector:@selector(onHostReady:) name:ChonkyFishHostReadyNotification object:PetHostProcess.shared];
    [center addObserver:self selector:@selector(onHostStopped:) name:ChonkyFishHostStoppedNotification object:PetHostProcess.shared];
    [center addObserver:self selector:@selector(onPluginResult:) name:ChonkyFishPluginResultNotification object:PetHostProcess.shared];
    [center addObserver:self selector:@selector(onLocaleChanged:) name:ChonkyFishLocaleChangedNotification object:PetHostProcess.shared];
    [self buildStatusMenu];
    if (PetShouldRestorePanelOnLaunch() || [PanelWelcome shouldOpenOnLaunch]) {
        [PanelWelcome showPreStageOnLaunch:PetPanelWindow()];
    }
    [PetHostProcess.shared startInBackground];
}

- (NSMenuItem *)addItem:(NSString *)title action:(SEL)action toMenu:(NSMenu *)menu {
    NSMenuItem *item = [menu addItemWithTitle:title action:action keyEquivalent:@""];
    item.target = self;
    return item;
}

- (void)onLocaleChanged:(NSNotification *)notification {
    (void)notification;
    PetInstallMainMenu();
    [self buildStatusMenu];
}

- (void)buildStatusMenu {
    NSMenu *menu = [[NSMenu alloc] init];
    menu.delegate = self;
    [self addItem:PetL(@"打开面板", @"Open Panel") action:@selector(openHomeFromMenu:) toMenu:menu];
    if ([PetHostProcess.shared isPluginActive:@CHONKYFISH_PLUGIN_WORK]) {
        [self addItem:PetL(@"打开工作台", @"Open Workbench") action:@selector(openWorkFromMenu:) toMenu:menu];
    }
    [self addItem:PetL(@"插件管理…", @"Plugins…") action:@selector(openPluginsFromMenu:) toMenu:menu];
    if (_view) [self addItem:PetL(@"显示大肥鱼", @"Show ChonkyFish") action:@selector(showPetFromMenu:) toMenu:menu];
    if (_view.onQuickChatTap) [self addItem:PetL(@"快速对话…", @"Quick Chat…") action:@selector(openQuickChatFromMenu:) toMenu:menu];
    _preventSleepItem = nil;
    if ([PetHostProcess.shared isPluginActive:@CHONKYFISH_PLUGIN_PREFERENCES]) {
        _preventSleepItem = [self addItem:PetL(@"锁屏保持运行（不休眠）", @"Keep Running When Locked") action:@selector(togglePreventSleepFromMenu:) toMenu:menu];
        _preventSleepItem.toolTip = PetL(@"阻止 macOS 空闲系统睡眠，仅锁屏/熄屏时日程与后台陪伴继续运行（合盖仍休眠）", @"Prevent idle system sleep while locked so schedules and companion stay active (closing lid still sleeps).");
    }
    [menu addItem:[NSMenuItem separatorItem]];
    [menu addItemWithTitle:PetL(@"退出", @"Quit") action:@selector(terminate:) keyEquivalent:@"q"];
    _status.menu = menu;
    [self syncPreventSleepMenuState];
}

- (void)onHostReady:(NSNotification *)notification {
    [self unloadContributions];
    if ([PetHostProcess.shared isPluginActive:@CHONKYFISH_PLUGIN_AVATAR]) [self showAvatar];
    BOOL quickChat = [PetHostProcess.shared isPluginActive:@CHONKYFISH_PLUGIN_QUICK_CHAT];
    BOOL notices = [PetHostProcess.shared isPluginActive:@CHONKYFISH_PLUGIN_WORK_NOTICE] && !PetHostProcess.shared.isCompanionReadOnly;
    if (_view && (quickChat || notices)) [self startBubblesWithChat:quickChat notices:notices];
    if ([PetHostProcess.shared isPluginActive:@CHONKYFISH_PLUGIN_PREFERENCES]) {
        [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(onPreventSleepChanged:)
                                                     name:ChonkyFishPreventSleepChangedNotification object:nil];
    }
    [self buildStatusMenu];
    if (PetShouldRestorePanelOnLaunch() || [PanelWelcome shouldOpenOnLaunch]) PetOpenMenu(nil);
}

- (void)onHostStopped:(NSNotification *)notification {
    [self unloadContributions];
    [self buildStatusMenu];
    if ([notification.userInfo[@"pending"] boolValue]) {
        PetPluginResult(@{@"ok":@NO, @"error":PetL(@"连接中断，保存结果未确认，请重新打开插件管理页核对。", @"Connection lost before saving was confirmed. Reopen Plugins to verify.")});
    }
}

- (void)onPluginResult:(NSNotification *)notification {
    PetPluginResult(notification.userInfo);
}

- (void)unloadContributions {
    SetWorkNoticeHandler(nil);
    [[NSNotificationCenter defaultCenter] removeObserver:self name:ChonkyFishPreventSleepChangedNotification object:nil];
    [_bubbleController shutdown];
    _bubbleController = nil;
    [_view shutdown];
    _view = nil;
    [_panel orderOut:nil];
    [_panel setContentView:nil];
    _panel = nil;
    PetClosePages();
}

- (void)showAvatar {
    NSScreen *screen = NSScreen.mainScreen;
    NSURL *root = [NSBundle.mainBundle.resourceURL URLByAppendingPathComponent:@"random"];
    NSRect frame = PetFrame(screen.visibleFrame, NO);
    id panel = PetPanelCreate(frame);
    PetView *view = PetViewCreate(NSMakeRect(0, 0, frame.size.width, frame.size.height), root);
    [panel setContentView:view];
    [panel orderFrontRegardless];
    _panel = panel;
    _view = view;
}

- (void)startBubblesWithChat:(BOOL)quickChat notices:(BOOL)notices {
    NSWindow *panel = _panel;
    PetView *view = _view;
    PetBubbleController *bubble = [[PetBubbleController alloc] initWithPetWindow:panel];
    _bubbleController = bubble;
    __weak PetBubbleController *weakBubble = bubble;
    view.onAnchorChanged = ^(NSRect petFrame, BOOL hidden) {
        [weakBubble updatePetFrame:petFrame hidden:hidden];
    };
    if (quickChat) {
        view.onQuickChatTap = ^{ [weakBubble toggleQuickInput]; };
        [bubble start];
    }
    if (notices) SetWorkNoticeHandler(^(WorkNoticeKind kind) { [weakBubble showWorkNotice:kind]; });
}

- (void)openHomeFromMenu:(id)sender {
    PetOpenMenu(nil);
}

- (void)openWorkFromMenu:(id)sender {
    OpenWorkWindow();
}

- (void)openPluginsFromMenu:(id)sender {
    PetOpenPlugins();
}

- (void)onPreventSleepChanged:(NSNotification *)notification {
    (void)notification;
    [self syncPreventSleepMenuState];
}

- (void)menuNeedsUpdate:(NSMenu *)menu {
    (void)menu;
    [self syncPreventSleepMenuState];
}

- (void)showPetFromMenu:(id)sender {
    (void)sender;
    [_view showPet];
}

- (void)openQuickChatFromMenu:(id)sender {
    (void)sender;
    [_view showPet];
    [_bubbleController openQuickInput];
}

- (void)togglePreventSleepFromMenu:(id)sender {
    (void)sender;
    BOOL next = ![PetPowerGuard.shared preventIdleSleep];
    [PetHostProcess.shared syncPreventIdleSleepPreference:next];
    [self syncPreventSleepMenuState];
}

- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
    if (!ConfirmWorkQuit()) return NSTerminateCancel;
    FlushWorkDrafts(^(BOOL saved) {
        if (!saved) {
            NSAlert *alert = [NSAlert new];
            alert.messageText = PetL(@"工作台草稿可能尚未保存", @"Workbench drafts may not be saved");
            alert.informativeText = PetL(@"现在退出可能丢失最近的修改。", @"Quitting now may lose recent edits.");
            [alert addButtonWithTitle:PetL(@"返回工作台", @"Back to Workbench")];
            [alert addButtonWithTitle:PetL(@"仍然退出", @"Quit Anyway")];
            if ([alert runModal] != NSAlertSecondButtonReturn) {
                CancelWorkQuit();
                [sender replyToApplicationShouldTerminate:NO];
                OpenWorkWindow();
                return;
            }
        }
        [[NSNotificationCenter defaultCenter] removeObserver:self];
        [self unloadContributions];
        self->_status.menu = nil;
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            [PetHostProcess.shared shutdown];
            [WorkHostProcess waitForShutdown];
            dispatch_async(dispatch_get_main_queue(), ^{
                [sender replyToApplicationShouldTerminate:YES];
            });
        });
    });
    return NSTerminateLater;
}

- (BOOL)applicationShouldHandleReopen:(NSApplication *)sender hasVisibleWindows:(BOOL)flag {
    // The floating avatar can be visible while the main window is closed or minimized.
    PetOpenMenu(nil);
    return NO;
}

@end

int main(void) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        PetApp *delegate = [PetApp new];
        app.delegate = delegate;
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        [app run];
    }
    return 0;
}
