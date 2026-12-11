#import <Cocoa/Cocoa.h>

extern NSRect PetFrame(NSRect visible, BOOL hidden);
extern id PetPanelCreate(NSRect frame);

@interface PetView : NSView
- (void)showPet;
@end

extern PetView *PetViewCreate(NSRect frame, NSURL *root);

@interface PetApp : NSObject <NSApplicationDelegate>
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
    NSStatusItem *_status;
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
    NSMenuItem *show = [[NSMenuItem alloc] initWithTitle:@"显示大肥鱼" action:@selector(showPetFromMenu:) keyEquivalent:@""];
    show.target = self;
    [menu addItem:show];
    [menu addItemWithTitle:@"退出" action:@selector(terminate:) keyEquivalent:@"q"];
    _status.menu = menu;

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

- (void)showPetFromMenu:(id)sender {
    [_view showPet];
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
