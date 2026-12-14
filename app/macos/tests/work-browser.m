#import <Cocoa/Cocoa.h>
#import "WorkBrowser.h"
#import <QuartzCore/QuartzCore.h>
#import "WorkHostProcess.h"
#import "PetBuildConfig.h"

static NSInteger hostPort;
NSNotificationName const ChonkyFishHostStoppedNotification = @"testHostStopped";
@interface PetHostProcess : NSObject
@end
@implementation PetHostProcess
+ (instancetype)shared {
    static PetHostProcess *host;
    if (!host) host = [PetHostProcess new];
    return host;
}
- (NSInteger)currentPort { return hostPort; }
- (BOOL)isPluginActive:(NSString *)name { return YES; }
- (BOOL)isCompanionReadOnly { return NO; }
@end

@interface BrowserHandler : NSObject <WKScriptMessageHandlerWithReply>
@property(strong) WorkBrowser *browser;
@end
@implementation BrowserHandler
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message
                 replyHandler:(void (^)(id, NSString *))reply {
    [_browser handle:message.body reply:reply];
}
@end

static BOOL waitFor(BOOL (^predicate)(void)) {
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:4];
    while (!predicate() && deadline.timeIntervalSinceNow > 0)
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.02]];
    return predicate();
}

static id evaluate(WKWebView *web, NSString *source) {
    __block BOOL done = NO;
    __block id result;
    [web evaluateJavaScript:source completionHandler:^(id value, NSError *error) {
        done = YES;
        result = value;
        if (error) NSLog(@"%@", error);
    }];
    return waitFor(^BOOL { return done; }) ? result : nil;
}

static WKWebView *siteView(WKWebView *parent) {
    for (NSView *view in parent.subviews) if ([view isKindOfClass:WKWebView.class]) return (WKWebView *)view;
    return nil;
}

// Capture only this fixture's own window. A WebKit snapshot deliberately
// excludes the overlay, and a layer's opacity cannot prove it is on top.
static BOOL visiblePointer(NSView *pointer, CGPoint tip) {
    NSWindow *window = pointer.window;
    if (!window || pointer.hidden) return NO;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    CGImageRef image = CGWindowListCreateImage(CGRectNull, kCGWindowListOptionIncludingWindow,
        (CGWindowID)window.windowNumber, kCGWindowImageBoundsIgnoreFraming | kCGWindowImageNominalResolution);
#pragma clang diagnostic pop
    if (!image) return NO;
    NSBitmapImageRep *pixels = [[NSBitmapImageRep alloc] initWithCGImage:image];
    CGImageRelease(image);
    NSPoint p = [pointer convertPoint:tip toView:nil];
    // The arrow body starts just inside the tip and turns inward near edges.
    NSInteger dx = tip.x > NSWidth(pointer.bounds) - 24 ? -1 : 1;
    NSInteger dy = tip.y > NSHeight(pointer.bounds) - 24 ? -1 : 1;
    NSInteger blue = 0;
    for (int x = 3; x <= 11; x++) for (int y = 3; y <= 11; y++) {
        NSColor *pixel = [[pixels colorAtX:floor(p.x) + x * dx y:pixels.pixelsHigh - floor(p.y) + y * dy]
            colorUsingColorSpace:NSColorSpace.sRGBColorSpace];
        if (pixel.blueComponent > .77 && pixel.redComponent < .35 && pixel.greenComponent < .65) blue++;
    }
    return blue > 25;
}

#define CHECK(...) do { if (!(__VA_ARGS__)) { NSLog(@"FAIL %d %s", __LINE__, #__VA_ARGS__); return 1; } } while (0)
int main(int argc, const char **argv) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
        hostPort = atoi(argv[2]);
        NSString *site = [@"http://127.0.0.1:" stringByAppendingString:@(argv[1])];
        NSString *private = [@"http://127.0.0.1:" stringByAppendingString:@(argv[2])];
        WKWebView *parent = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 1120, 720)];
        NSWindow *window = [[NSWindow alloc] initWithContentRect:parent.bounds styleMask:NSWindowStyleMaskTitled
            backing:NSBackingStoreBuffered defer:NO];
        window.contentView = parent;
        [parent loadHTMLString:@"<script>window.workBrowserChanged = state => { window.last = state }</script>" baseURL:nil];
        CHECK(waitFor(^BOOL { return !parent.loading && parent.URL != nil; }));
        __block BOOL foreground = YES;
        WorkBrowser *browser = [[WorkBrowser alloc] initWithWebView:parent foreground:^BOOL { return foreground; }];
        BOOL (^send)(NSDictionary *) = ^BOOL(NSDictionary *message) {
            __block BOOL success = NO;
            [browser handle:message reply:^(id value, NSString *error) { success = !error && [value isEqual:@YES]; }];
            return success;
        };
        NSMutableDictionary *show = [@{@"action":@"show", @"tab":@"one", @"url":[site stringByAppendingString:@"/a"],
            @"viewportWidth":@1120, @"viewportHeight":@720, @"x":@650, @"y":@188,
            @"width":@470, @"height":@532} mutableCopy];
        foreground = NO;
        CHECK(!send(show));
        foreground = YES;
        for (NSString *key in @[@"x", @"y", @"width", @"height", @"viewportHeight", @"viewportWidth"]) {
            NSMutableDictionary *invalid = [show mutableCopy];
            invalid[key] = @0;
            CHECK(!send(invalid));
        }
        NSMutableDictionary *overlap = [show mutableCopy];
        overlap[@"y"] = @(CHONKYFISH_WORK_INSPECTOR_TOOLBAR_HEIGHT - 1);
        CHECK(!send(overlap));
        overlap[@"y"] = @(CHONKYFISH_WORK_INSPECTOR_TOOLBAR_HEIGHT);
        CHECK(!NSIsEmptyRect(WorkInspectorFrame(overlap, parent)));
        CHECK(!siteView(parent) && send(show));
        WKWebView *first = siteView(parent);
        CHECK([[first valueForKey:@"pointer"] isHidden]);
        CHECK(first && first.configuration.userContentController != parent.configuration.userContentController);
        CHECK(!first.configuration.websiteDataStore.isPersistent);
        CHECK(NSEqualRects(first.frame, NSMakeRect(650, parent.flipped ? 188 : 0, 470, 532)));
        CHECK(waitFor(^BOOL { return !first.loading && [first.title isEqual:@"/a ready"]; }));
        NSPoint inside = NSMakePoint(NSMidX(first.frame), NSMidY(first.frame));
        CHECK([[parent hitTest:[parent convertPoint:inside toView:parent.superview]] isDescendantOf:first]);
        CHECK(![[parent hitTest:NSMakePoint(85, 200)] isDescendantOf:first]);
        CHECK([evaluate(first, @"typeof window.webkit?.messageHandlers") isEqual:@"undefined"]);
        CHECK(waitFor(^BOOL { return [evaluate(parent, @"window.last?.title") isEqual:@"/a ready"]; }));
        CHECK([evaluate(first, @"document.getElementById('field').value = 'kept'") isEqual:@"kept"]);
        show[@"x"] = @700; show[@"width"] = @420;
        CHECK(send(show) && siteView(parent) == first && NSWidth(first.frame) == 420);
        show[@"tab"] = @"two";
        show[@"url"] = [site stringByAppendingString:@"/b"];
        CHECK(send(show));
        WKWebView *second = siteView(parent);
        CHECK(second && second != first && !first.superview);
        CHECK(waitFor(^BOOL { return !second.loading && [second.title isEqual:@"/b ready"]; }));
        CHECK(!send(@{@"action":@"navigate", @"tab":@"one", @"url":site}));
        foreground = NO;
        CHECK(send(@{@"action":@"close", @"tab":@"two"}) && !siteView(parent));
        foreground = YES;
        show[@"tab"] = @"one";
        CHECK(send(show) && siteView(parent) == first);
        CHECK([evaluate(first, @"document.getElementById('field').value") isEqual:@"kept"]);
        CHECK(send(@{@"action":@"reload", @"tab":@"one"}));
        CHECK(waitFor(^BOOL { return !first.loading && [first.title isEqual:@"/a ready"] &&
            [evaluate(first, @"document.getElementById('field').value") isEqual:@""]; }));
        CHECK([evaluate(first, @"history.pushState({}, '', '/a?filter=1'); document.title = '已筛选'") isEqual:@"已筛选"]);
        CHECK(waitFor(^BOOL { return [evaluate(parent, @"window.last?.title === '已筛选' && window.last.url.endsWith('?filter=1')")
            isEqual:@YES]; }));
        for (NSString *url in @[private, @"javascript:alert(1)", @"data:text/html,hello", @"file:///etc/passwd",
                @"fish-visual://a/", @"https://user:pass@example.invalid/", @"http://x\n/path", @"mailto:test"]) {
            CHECK(!send(@{@"action":@"navigate", @"tab":@"one", @"url":url}));
        }
        CHECK(send(@{@"action":@"navigate", @"tab":@"one", @"url":show[@"url"]}));
        CHECK(waitFor(^BOOL { return !first.loading && [first.title isEqual:@"/b ready"] && first.canGoBack; }));
        CHECK(send(@{@"action":@"back", @"tab":@"one"}));
        CHECK(waitFor(^BOOL { return !first.loading && [first.URL.path isEqual:@"/a"] && first.canGoForward; }));
        CHECK(send(@{@"action":@"forward", @"tab":@"one"}));
        CHECK(waitFor(^BOOL { return !first.loading && [first.URL.path isEqual:@"/b"]; }));
        CHECK(send(@{@"action":@"navigate", @"tab":@"one", @"url":[site stringByAppendingString:@"/redirect"]}));
        CHECK(waitFor(^BOOL { return !first.loading; }));
        CHECK(![first.URL.absoluteString hasPrefix:private]);
        CHECK(send(@{@"action":@"stop", @"tab":@"one"}));
        foreground = NO;
        CHECK(send(@{@"action":@"hide"}) && !siteView(parent));
        foreground = YES;
        CHECK(send(show) && siteView(parent) == first);
        [NSNotificationCenter.defaultCenter postNotificationName:ChonkyFishHostStoppedNotification object:PetHostProcess.shared];
        CHECK(!siteView(parent));
        // Real bundled workbench + native website + stdio broker + per-turn CLI.
        WKUserContentController *content = parent.configuration.userContentController;
        BrowserHandler *handler = [BrowserHandler new];
        handler.browser = browser;
        [content addScriptMessageHandlerWithReply:handler contentWorld:WKContentWorld.pageWorld name:@"workInspector"];
        NSString *bootstrap = @"window.initialWorkSelection={projectId:'p',threadId:'a'};"
            "Object.defineProperty(document,'hidden',{value:false});"
            "Object.defineProperty(window.webkit.messageHandlers,'work',{value:{postMessage:m=>{if(m.type==='snapshot')window.first=m}}})";
        [content addUserScript:[[WKUserScript alloc] initWithSource:bootstrap
            injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
        NSURL *page = [NSURL fileURLWithPath:[NSHomeDirectory() stringByAppendingPathComponent:@"work.html"]];
        [parent loadFileURL:page allowingReadAccessToURL:page];
        CHECK(waitFor(^BOOL { return !parent.loading && [parent.URL isEqual:page]; }));
        CHECK([evaluate(parent, @"window.receiveWork({requestId:first.requestId,ok:true,state:{revision:1,"
            "projects:[{id:'p',name:'demo',path:'/project'}],providers:{codex:{available:true}},"
            "threads:[{id:'a',projectId:'p',title:'demo',turnId:'t',provider:'codex',draft:'',status:'running',messages:[]}]}});true") boolValue]);
        __block NSDictionary *answer;
        WorkHostProcess *host = [[WorkHostProcess alloc] initWithReply:^(NSDictionary *reply) { answer = reply; }];
        // Render behind other windows without taking focus or mouse input.
        window.ignoresMouseEvents = YES;
        [window orderBack:nil];
        __block BOOL parked = NO, typed = NO, clicked = NO, visible = NO, hovered = NO, corner = NO;
        __block BOOL selected = NO, scrolled = NO;
        host.browserRequest = ^(NSDictionary *request, void (^finish)(NSDictionary *)) {
            [browser automate:request reply:^(NSDictionary *result) {
                WKWebView *web = siteView(parent);
                NSView *pointer = [web valueForKey:@"pointer"];
                CALayer *arrow = pointer.layer.sublayers.lastObject;
                NSString *action = request[@"command"][@"action"];
                if (pointer.superview && !pointer.hidden && NSEqualRects(pointer.frame, web.frame) &&
                    ![pointer hitTest:NSZeroPoint] && arrow.opacity == 1) {
                    if (!typed && [request[@"command"][@"operation"] isEqual:@"snapshot"]) {
                        parked = visiblePointer(pointer, arrow.position);
                    }
                    if ([action isEqual:@"type"]) typed = arrow.position.x < 150 && arrow.position.y < 50;
                    if ([action isEqual:@"select"]) selected = arrow.position.x > 200 && arrow.position.y < 50;
                    if ([action isEqual:@"scroll"]) scrolled = fabs(arrow.position.x - NSMidX(web.bounds)) <= 1 &&
                        fabs(arrow.position.y - NSMidY(web.bounds)) <= 1;
                    if ([action isEqual:@"click"] && [pointer.layer.sublayers.firstObject animationForKey:@"click"]) {
                        clicked = YES;
                        CGPoint tip = arrow.position;
                        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 1100 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
                            visible = visiblePointer(pointer, tip);
                            finish(result);
                        });
                        return;
                    }
                    if (web.pageZoom < 1 && fabs(arrow.position.x - 30 * web.pageZoom) < .01 &&
                        fabs(arrow.position.y - 18 * web.pageZoom) < .01) hovered = YES;
                    if (web.pageZoom < 1 && fabs(arrow.position.x - 388 * web.pageZoom) < .01 &&
                        fabs(arrow.position.y - 842 * web.pageZoom) < .01) corner = visiblePointer(pointer, arrow.position);
                }
                finish(result);
            }];
        };
        [host send:@{@"type":@"test", @"requestId":@"browser-test", @"site":site}];
        NSDate *until = [NSDate dateWithTimeIntervalSinceNow:28];
        while (!answer && until.timeIntervalSinceNow > 0)
            [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
        if (![answer[@"ok"] boolValue]) NSLog(@"Browser automation error %@ %@", answer,
            evaluate(parent, @"document.getElementById('inspector').innerText"));
        CHECK([answer[@"ok"] boolValue]);
        CHECK(parked);
        CHECK(typed && clicked);
        CHECK(visible);
        CHECK(selected && scrolled);
        CHECK(hovered && corner);
        CHECK(waitFor(^BOOL {
            NSView *pointer = [siteView(parent) valueForKey:@"pointer"];
            return fabs(pointer.layer.sublayers.lastObject.opacity - .18) < .01;
        }));
        CHECK([evaluate(parent, @"document.querySelector('.browser-control button:last-of-type').textContent") isEqual:@"交还控制"]);
        CHECK([evaluate(parent, @"document.querySelector('.browser-control button:last-of-type').click(); true") boolValue]);
        CHECK(waitFor(^BOOL { return [evaluate(parent, @"document.querySelector('.browser-control button:last-of-type').textContent") isEqual:@"接管"]; }));
        NSView *pointer = [siteView(parent) valueForKey:@"pointer"];
        CHECK(waitFor(^BOOL { return !pointer.hidden && pointer.layer.sublayers.lastObject.opacity == 1; }));
        if (!NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) {
            WKWebView *siteTab = siteView(parent);
            CHECK([evaluate(siteTab, @"document.querySelector('button').onclick = () => window.clicked = true; true") boolValue]);
            __block NSDictionary *interrupted;
            [browser automate:@{@"threadId":@"a", @"turnId":@"t",
                                @"command":@{@"operation":@"act", @"action":@"click", @"selector":@"button"}}
                        reply:^(NSDictionary *result) { interrupted = result; }];
            CHECK(waitFor(^BOOL { return [pointer.layer.sublayers.lastObject animationForKey:@"move"] != nil; }));
            CHECK([evaluate(parent, @"document.querySelector('.browser-control button:last-of-type').click(); true") boolValue]);
            CHECK(waitFor(^BOOL { return interrupted != nil; }));
            CHECK(interrupted[@"error"] && [evaluate(siteTab, @"!window.clicked") boolValue]);
            CHECK([evaluate(parent, @"document.querySelector('.browser-control button:last-of-type').click(); true") boolValue]);
        }
        CHECK([evaluate(parent, @"window.receiveWork({type:'update',state:{revision:2,"
            "projects:[{id:'p',name:'demo',path:'/project'}],providers:{codex:{available:true}},"
            "threads:[{id:'a',projectId:'p',title:'demo',turnId:'t',provider:'codex',draft:'',status:'completed',messages:[]}]}});true") boolValue]);
        CHECK(waitFor(^BOOL { return pointer.hidden; }));
        [host stop];
        [WorkHostProcess waitForShutdown];
        [browser reset];
        return 0;
    }
}
