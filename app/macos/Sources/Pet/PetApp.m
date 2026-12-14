#import <Cocoa/Cocoa.h>
#import "PetHostProcess.h"
#import "PetPowerGuard.h"
#import "PetBubbleController.h"
#import "PetView.h"

extern NSRect PetFrame(NSRect visible, BOOL hidden);
extern id PetPanelCreate(NSRect frame);

@interface PetApp : NSObject <NSApplicationDelegate, NSMenuDelegate>
@end

static void PetInstallMainMenu(void) {
    NSMenu *mainMenu = [[NSMenu alloc] init];

    NSMenuItem *appItem = [[NSMenuItem alloc] init];
    NSMenu *appMenu = [[NSMenu alloc] initWithTitle:@"大肥鱼"];
    [appMenu addItemWithTitle:@"退出大肥鱼" action:@selector(terminate:) keyEquivalent:@"q"];
    appItem.submenu = appMenu;
    [mainMenu addItem:appItem];

    NSMenuItem *editItem = [[NSMenuItem alloc] init];
    NSMenu *editMenu = [[NSMenu alloc] initWithTitle:@"编辑"];
    [editMenu addItemWithTitle:@"撤销" action:@selector(undo:) keyEquivalent:@"z"];
    NSMenuItem *redo = [editMenu addItemWithTitle:@"重做" action:@selector(redo:) keyEquivalent:@"z"];
    redo.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
    [editMenu addItem:[NSMenuItem separatorItem]];
    [editMenu addItemWithTitle:@"剪切" action:@selector(cut:) keyEquivalent:@"x"];
    [editMenu addItemWithTitle:@"拷贝" action:@selector(copy:) keyEquivalent:@"c"];
    [editMenu addItemWithTitle:@"粘贴" action:@selector(paste:) keyEquivalent:@"v"];
    [editMenu addItemWithTitle:@"全选" action:@selector(selectAll:) keyEquivalent:@"a"];
    editItem.submenu = editMenu;
    [mainMenu addItem:editItem];

    NSMenuItem *windowItem = [[NSMenuItem alloc] init];
    NSMenu *windowMenu = [[NSMenu alloc] initWithTitle:@"窗口"];
    [windowMenu addItemWithTitle:@"关闭窗口" action:@selector(performClose:) keyEquivalent:@"w"];
    [windowMenu addItemWithTitle:@"最小化" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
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
    NSMenu *menu = [[NSMenu alloc] init];
    menu.delegate = self;
    NSMenuItem *show = [[NSMenuItem alloc] initWithTitle:@"显示大肥鱼" action:@selector(showPetFromMenu:) keyEquivalent:@""];
    show.target = self;
    [menu addItem:show];
    NSMenuItem *quickChat = [[NSMenuItem alloc] initWithTitle:@"快速对话…" action:@selector(openQuickChatFromMenu:) keyEquivalent:@""];
    quickChat.target = self;
    [menu addItem:quickChat];
    _preventSleepItem = [[NSMenuItem alloc] initWithTitle:@"锁屏保持运行（不休眠）" action:@selector(togglePreventSleepFromMenu:) keyEquivalent:@""];
    _preventSleepItem.target = self;
    _preventSleepItem.toolTip = @"阻止 macOS 空闲系统睡眠，仅锁屏/熄屏时日程与后台陪伴继续运行（合盖仍休眠）";
    [menu addItem:_preventSleepItem];
    [menu addItem:[NSMenuItem separatorItem]];
    [menu addItemWithTitle:@"退出" action:@selector(terminate:) keyEquivalent:@"q"];
    _status.menu = menu;
    [self syncPreventSleepMenuState];

    [[NSNotificationCenter defaultCenter] addObserver:self
                                             selector:@selector(onPreventSleepChanged:)
                                                 name:ChonkyFishPreventSleepChangedNotification
                                               object:nil];

    NSScreen *screen = NSScreen.mainScreen;
    NSURL *root = [NSBundle.mainBundle.resourceURL URLByAppendingPathComponent:@"random"];
    NSRect frame = PetFrame(screen.visibleFrame, NO);
    id panel = PetPanelCreate(frame);
    PetView *view = PetViewCreate(NSMakeRect(0, 0, frame.size.width, frame.size.height), root);
    [panel setContentView:view];
    [panel orderFrontRegardless];
    _panel = panel;
    _view = view;

    PetBubbleController *bubble = [[PetBubbleController alloc] initWithPetWindow:panel];
    _bubbleController = bubble;
    __weak PetBubbleController *weakBubble = bubble;
    view.onQuickChatTap = ^{
        [weakBubble toggleQuickInput];
    };
    view.onAnchorChanged = ^(NSRect petFrame, BOOL hidden) {
        [weakBubble updatePetFrame:petFrame hidden:hidden];
    };
    [bubble start];
    [PetHostProcess.shared startInBackground];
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
    _preventSleepItem.state = next ? NSControlStateValueOn : NSControlStateValueOff;
}

- (void)applicationWillTerminate:(NSNotification *)notification {
    (void)notification;
    [_bubbleController shutdown];
    [PetHostProcess.shared shutdown];
}

- (BOOL)applicationShouldHandleReopen:(NSApplication *)sender hasVisibleWindows:(BOOL)flag {
    [_view showPet];
    return NO;
}

@end

int main(void) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        PetApp *delegate = [PetApp new];
        app.delegate = delegate;
        [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
        [app run];
    }
    return 0;
}
