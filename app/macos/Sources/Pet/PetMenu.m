#import "PetMenu.h"
#import "PetHostProcess.h"
#import "PetBuildConfig.h"
#import <WebKit/WebKit.h>

static NSMutableDictionary<NSString *, NSWindow *> *PageWindows;

static void openHome(void) {
    NSInteger port = [PetHostProcess.shared ensureRunningPort];
    if (port <= 0) {
        NSAlert *alert = [[NSAlert alloc] init];
        alert.messageText = @"页面没打开";
        alert.informativeText = @"桌面页面宿主没有启动。";
        [alert runModal];
        return;
    }
    if (!PageWindows) PageWindows = [NSMutableDictionary dictionary];
    NSWindow *window = PageWindows[@"home"];
    if (!window) {
        window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 1100, 760)
                                              styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable
                                                backing:NSBackingStoreBuffered
                                                  defer:NO];
        window.title = @"大肥鱼";
        window.minSize = NSMakeSize(720, 520);
        window.titlebarAppearsTransparent = YES;
        window.backgroundColor = [NSColor colorWithSRGBRed:0.984 green:0.992 blue:1.0 alpha:1.0];
        window.releasedWhenClosed = NO;
        WKWebView *web = [[WKWebView alloc] initWithFrame:window.contentView.bounds];
        web.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        window.contentView = web;
        PageWindows[@"home"] = window;
    }
    WKWebView *web = (WKWebView *)window.contentView;
    NSString *address = [NSString stringWithFormat:@"http://127.0.0.1:%ld%@", (long)port, @CHONKYFISH_ROUTE_PAGE];
    [web loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:address]]];
    [window center];
    [window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
}

void PetOpenMenu(NSView *view) {
    (void)view;
    openHome();
}
