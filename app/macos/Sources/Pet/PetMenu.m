#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import "PetBuildConfig.h"

static NSTask *ServerTask;
static NSInteger ServerPort;
static NSMutableDictionary<NSString *, NSWindow *> *PageWindows;

@interface PetMenuTarget : NSObject
+ (instancetype)shared;
- (void)openHome;
@end

@implementation PetMenuTarget

+ (instancetype)shared {
    static PetMenuTarget *target;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ target = [PetMenuTarget new]; });
    return target;
}

- (void)ensureServer {
    if (ServerPort > 0 && ServerTask.running) return;
    ServerTask = [[NSTask alloc] init];
    ServerTask.executableURL = [NSURL fileURLWithPath:@CHONKYFISH_NODE];
    ServerTask.arguments = @[@CHONKYFISH_PAGE_SERVER];
    NSPipe *pipe = [NSPipe pipe];
    ServerTask.standardOutput = pipe;
    NSError *error = nil;
    if (![ServerTask launchAndReturnError:&error]) {
        ServerPort = 0;
        return;
    }
    NSMutableData *buffer = [NSMutableData data];
    NSFileHandle *handle = pipe.fileHandleForReading;
    while (ServerPort <= 0) {
        NSData *chunk = handle.availableData;
        if (chunk.length == 0) break;
        [buffer appendData:chunk];
        NSString *text = [[NSString alloc] initWithData:buffer encoding:NSUTF8StringEncoding];
        NSRange marker = [text rangeOfString:@"PORT="];
        if (marker.location != NSNotFound) {
            ServerPort = [[text substringFromIndex:NSMaxRange(marker)] integerValue];
        }
    }
}

- (void)openHome {
    [self ensureServer];
    if (ServerPort <= 0) {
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
    NSString *address = [NSString stringWithFormat:@"http://127.0.0.1:%ld/page", (long)ServerPort];
    [web loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:address]]];
    [window center];
    [window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
}

@end

void PetOpenMenu(NSView *view) {
    (void)view;
    [PetMenuTarget.shared openHome];
}
