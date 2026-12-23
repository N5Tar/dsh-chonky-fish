#import <Cocoa/Cocoa.h>
#import "WorkBrowser.h"
#import "algorithms/WorkInspectorFrame.h"
#import "WorkMiniPlayer.h"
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
    for (NSView *surface in parent.subviews) {
        NSView *view = surface.subviews.firstObject;
        if ([view isKindOfClass:WKWebView.class]) return (WKWebView *)view;
    }
    return nil;
}

static NSEvent *mouse(NSWindow *window, NSEventType type, NSPoint point) {
    return [NSEvent mouseEventWithType:type location:point modifierFlags:0 timestamp:0
        windowNumber:window.windowNumber context:nil eventNumber:1 clickCount:1 pressure:1];
}

static void drag(WorkMiniPlayer *player, NSPoint local, CGFloat dx, CGFloat dy) {
    NSPoint start = [player convertPoint:local toView:nil], end = NSMakePoint(start.x + dx, start.y - dy);
    [player mouseDown:mouse(player.window, NSEventTypeLeftMouseDown, start)];
    [player mouseDragged:mouse(player.window, NSEventTypeLeftMouseDragged, end)];
    [player mouseUp:mouse(player.window, NSEventTypeLeftMouseUp, end)];
}

// WindowServer redacts window images when the login session is locked.
// In that case check the WebKit and cursor pixels separately.
static BOOL locked;
static NSBitmapImageRep *windowPixels(NSWindow *window) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    CGImageRef image = CGWindowListCreateImage(CGRectNull, kCGWindowListOptionIncludingWindow,
        (CGWindowID)window.windowNumber, kCGWindowImageBoundsIgnoreFraming | kCGWindowImageNominalResolution);
#pragma clang diagnostic pop
    if (!image) return nil;
    NSBitmapImageRep *pixels = [[NSBitmapImageRep alloc] initWithCGImage:image];
    CGImageRelease(image);
    return pixels;
}

static BOOL sameFrame(NSRect a, NSRect b) {
    return fabs(NSMinX(a) - NSMinX(b)) < .01 && fabs(NSMinY(a) - NSMinY(b)) < .01 &&
        fabs(NSWidth(a) - NSWidth(b)) < .01 && fabs(NSHeight(a) - NSHeight(b)) < .01;
}

static BOOL fullDesktop(WKWebView *web) {
    NSView *surface = web.superview;
    if (web.pageZoom != 1 || !NSEqualSizes(web.bounds.size, NSMakeSize(1280, 800)) ||
        !sameFrame(web.visibleRect, web.bounds) ||
        !sameFrame([web convertRect:web.bounds toView:surface.superview], surface.frame) ||
        !sameFrame([web.layer convertRect:web.layer.bounds toLayer:surface.superview.layer], surface.frame)) return NO;
    __block NSBitmapImageRep *pixels;
    NSRect rect;
    if (locked) {
        WKSnapshotConfiguration *config = [WKSnapshotConfiguration new];
        config.snapshotWidth = @(NSWidth(surface.frame));
        [web takeSnapshotWithConfiguration:config completionHandler:^(NSImage *image, NSError *error) {
            if (image) pixels = [NSBitmapImageRep imageRepWithData:image.TIFFRepresentation];
        }];
        if (!waitFor(^BOOL { return pixels != nil; })) return NO;
        rect = NSMakeRect(0, 0, pixels.pixelsWide, pixels.pixelsHigh);
    } else {
        pixels = windowPixels(web.window);
        if (!pixels) return NO;
        rect = [web convertRect:web.bounds toView:nil];
        rect.origin.y = pixels.pixelsHigh - NSMaxY(rect);
    }
    // /next paints these four edges only at the desktop CSS viewport.
    int (^rgb)(CGFloat, CGFloat) = ^int(CGFloat x, CGFloat y) {
        NSColor *c = [[pixels colorAtX:NSMinX(rect) + x * NSWidth(rect) y:NSMinY(rect) + y * NSHeight(rect)]
            colorUsingColorSpace:NSColorSpace.sRGBColorSpace];
        return (c.redComponent > .7 ? 4 : 0) | (c.greenComponent > .7 ? 2 : 0) | (c.blueComponent > .7 ? 1 : 0);
    };
    return rgb(.5, .02) == 4 && rgb(.9875, .5) == 2 && rgb(.5, .98) == 1 && rgb(.0125, .5) == 5;
}

static BOOL visiblePointer(NSView *pointer, CGPoint tip) {
    if (!pointer.window || pointer.hidden) return NO;
    NSBitmapImageRep *pixels;
    NSPoint p;
    if (locked) {
        pixels = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:ceil(NSWidth(pointer.bounds))
            pixelsHigh:ceil(NSHeight(pointer.bounds)) bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES
            isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
        NSGraphicsContext *bitmap = [NSGraphicsContext graphicsContextWithBitmapImageRep:pixels];
        CGContextRef context = bitmap.CGContext;
        CGContextTranslateCTM(context, 0, pixels.pixelsHigh);
        CGContextScaleCTM(context, 1, -1);
        [pointer.layer renderInContext:context];
        p = NSMakePoint(tip.x, pixels.pixelsHigh - tip.y);
    } else {
        pixels = windowPixels(pointer.window);
        p = [pointer convertPoint:tip toView:nil];
    }
    if (!pixels) return NO;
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
        NSDictionary *session = CFBridgingRelease(CGSessionCopyCurrentDictionary());
        locked = [session[@"CGSSessionScreenIsLocked"] boolValue];
        if (locked) puts("Locked session: verifying WebKit and pointer layers separately, no composite window capture.");
        hostPort = atoi(argv[2]);
        NSString *site = [@"http://127.0.0.1:" stringByAppendingString:@(argv[1])];
        NSString *private = [@"http://127.0.0.1:" stringByAppendingString:@(argv[2])];
        WKWebViewConfiguration *config = [WKWebViewConfiguration new];
        config.preferences.inactiveSchedulingPolicy = WKInactiveSchedulingPolicyNone;
        WKWebView *parent = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 1120, 720) configuration:config];
        NSWindow *window = [[NSWindow alloc] initWithContentRect:parent.bounds styleMask:NSWindowStyleMaskTitled
            backing:NSBackingStoreBuffered defer:NO];
        window.contentView = parent;
        [parent loadHTMLString:@"<script>window.workBrowserChanged = state => { window.last = state }</script>" baseURL:nil];
        CHECK(waitFor(^BOOL { return !parent.loading && parent.URL != nil; }));
        __block BOOL foreground = YES;
        WorkBrowser *browser = [[WorkBrowser alloc] initWithWebView:parent automation:YES foreground:^BOOL { return foreground; }];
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
        CHECK(NSEqualRects(first.superview.frame, NSMakeRect(650, parent.flipped ? 188 : 0, 470, 532)));
        CHECK(waitFor(^BOOL { return !first.loading && [first.title isEqual:@"/a ready"]; }));
        NSPoint inside = NSMakePoint(NSMidX(first.superview.frame), NSMidY(first.superview.frame));
        CHECK([[parent hitTest:[parent convertPoint:inside toView:parent.superview]] isDescendantOf:first]);
        CHECK(![[parent hitTest:NSMakePoint(85, 200)] isDescendantOf:first]);
        CHECK([evaluate(first, @"typeof window.webkit?.messageHandlers") isEqual:@"undefined"]);
        CHECK(waitFor(^BOOL { return [evaluate(parent, @"window.last?.title") isEqual:@"/a ready"]; }));
        CHECK([evaluate(parent, @"window.browserClicks=0; const changed=window.workBrowserChanged;"
            "window.workBrowserChanged=state=>{changed(state);if(state.clicked || state.focused)browserClicks++};true") boolValue]);
        [window makeFirstResponder:first];
        CGEventRef scroll = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 1, -40);
        CHECK(scroll);
        [first scrollWheel:[NSEvent eventWithCGEvent:scroll]];
        CFRelease(scroll);
        // Browser clicks come from mouse release, even when the page already has focus.
        NSPoint clickPoint = [parent convertPoint:inside toView:nil];
        NSView *clickTarget = [parent hitTest:[parent convertPoint:inside toView:parent.superview]];
        [clickTarget mouseDown:mouse(window, NSEventTypeLeftMouseDown, clickPoint)];
        CHECK([evaluate(parent, @"browserClicks") isEqual:@0]);
        [clickTarget mouseUp:mouse(window, NSEventTypeLeftMouseUp, clickPoint)];
        CHECK(waitFor(^BOOL { return [evaluate(parent, @"browserClicks===1 && window.last?.clicked && window.last?.tab==='one'") boolValue]; }));
        CHECK([evaluate(first, @"document.getElementById('field').value = 'kept'") isEqual:@"kept"]);
        show[@"x"] = @700; show[@"width"] = @420;
        CHECK(send(show) && siteView(parent) == first && NSWidth(first.superview.frame) == 420);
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
        WorkBrowser *manualBrowser = [[WorkBrowser alloc] initWithWebView:parent automation:NO foreground:^BOOL { return YES; }];
        __block BOOL accepted = NO;
        [manualBrowser handle:show reply:^(id value, NSString *error) { accepted = !error && [value isEqual:@YES]; }];
        CHECK(accepted && siteView(parent) && ![siteView(parent) valueForKey:@"pointer"]);
        NSMutableDictionary *floatingRequest = [show mutableCopy];
        floatingRequest[@"floating"] = @YES;
        for (NSDictionary *command in @[floatingRequest, @{@"action":@"control", @"tab":@"one", @"owner":@"agent"}]) {
            __block BOOL denied = NO;
            [manualBrowser handle:command reply:^(id value, NSString *error) { denied = !!error && !value; }];
            CHECK(denied && !manualBrowser.floatingView);
        }
        __block BOOL blocked = NO;
        [manualBrowser automate:@{@"command":@{@"operation":@"status"}} reply:^(NSDictionary *result) { blocked = !!result[@"error"]; }];
        CHECK(blocked);
        [manualBrowser reset];
        CHECK(!siteView(parent));
        // Real bundled workbench + native website + stdio broker + per-turn CLI.
        WKUserContentController *content = parent.configuration.userContentController;
        BrowserHandler *handler = [BrowserHandler new];
        handler.browser = browser;
        for (NSString *name in @[@"workFiles", @"workBrowser", @"workAutomation"])
            [content addScriptMessageHandlerWithReply:handler contentWorld:WKContentWorld.pageWorld name:name];
        // Keep the JS wrapper alive through reload. WebKit may otherwise
        // collect its expando mock while parsing the workbench bundle.
        NSString *bootstrap = @"window.initialWorkSelection={projectId:'p',threadId:'a'};"
            "Object.defineProperty(document,'hidden',{value:false});"
            "window.workTestHandlers=window.webkit.messageHandlers;"
            "Object.defineProperty(window.workTestHandlers,'work',{value:{postMessage:m=>{if(m.type==='snapshot')window.first=m}}})";
        [content addUserScript:[[WKUserScript alloc] initWithSource:bootstrap
            injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
        NSURL *page = [NSURL fileURLWithPath:[NSHomeDirectory() stringByAppendingPathComponent:@"work.html"]];
        [parent loadFileURL:page allowingReadAccessToURL:page];
        CHECK(waitFor(^BOOL { return !parent.loading && [parent.URL isEqual:page]; }));
        NSString *initialState = @"window.receiveWork({requestId:first.requestId,ok:true,state:{revision:1,"
            "projects:[{id:'p',name:'demo',path:'/project'}],providers:{codex:{available:true}},"
            "threads:[{id:'a',projectId:'p',title:'demo',turnId:'t',provider:'codex',draft:'',status:'running',messages:[]},"
            "{id:'b',projectId:'p',title:'other',turnId:'u',provider:'agy',draft:'',status:'running',messages:[]}]}});true";
        CHECK([evaluate(parent, initialState) boolValue]);
        __block NSDictionary *answer;
        WorkHostProcess *host = [[WorkHostProcess alloc] initWithReply:^(NSDictionary *reply) { answer = reply; }];
        // Render behind other windows without taking focus or mouse input.
        window.ignoresMouseEvents = YES;
        [window orderBack:nil];
        __block BOOL parked = NO, typed = NO, clicked = NO, visible = NO, hovered = NO, corner = NO;
        __block BOOL selected = NO, scrolled = NO;
        host.browserRequest = ^(NSDictionary *request, void (^finish)(NSDictionary *)) {
            if ([request[@"threadId"] isEqual:@"b"]) {
                [browser automate:request reply:finish];
                return;
            }
            [browser automate:request reply:^(NSDictionary *result) {
                WKWebView *web = siteView(parent);
                NSView *pointer = [web valueForKey:@"pointer"];
                CALayer *arrow = pointer.layer.sublayers.lastObject;
                NSString *action = request[@"command"][@"action"];
                CGFloat scale = NSWidth(pointer.bounds) / NSWidth(web.bounds);
                if (pointer.superview && !pointer.hidden && NSEqualRects(pointer.frame, web.superview.frame) &&
                    ![pointer hitTest:NSZeroPoint] && arrow.opacity == 1) {
                    if (!typed && [request[@"command"][@"operation"] isEqual:@"snapshot"]) {
                        parked = visiblePointer(pointer, arrow.position);
                    }
                    if ([action isEqual:@"type"]) typed = arrow.position.x < 150 && arrow.position.y < 50;
                    if ([action isEqual:@"select"]) {
                        NSNumber *center = evaluate(web, @"(() => {const r=document.querySelector('select').getBoundingClientRect(); return r.x + r.width / 2})()");
                        selected = center && fabs(arrow.position.x - center.doubleValue * scale) < 1 && arrow.position.y < 50;
                    }
                    if ([action isEqual:@"scroll"]) scrolled = fabs(arrow.position.x - NSMidX(pointer.bounds)) <= 1 &&
                        fabs(arrow.position.y - NSMidY(pointer.bounds)) <= 1;
                    if ([action isEqual:@"click"] && [pointer.layer.sublayers.firstObject animationForKey:@"click"]) {
                        clicked = YES;
                        CGPoint tip = arrow.position;
                        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 1100 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
                            visible = visiblePointer(pointer, tip);
                            finish(result);
                        });
                        return;
                    }
                    if (scale < 1 && fabs(arrow.position.x - 30 * scale) < .01 &&
                        fabs(arrow.position.y - 18 * scale) < .01) hovered = YES;
                    if (scale < 1 && fabs(arrow.position.x - 388 * scale) < .01 &&
                        fabs(arrow.position.y - 842 * scale) < .01) corner = visiblePointer(pointer, arrow.position);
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
        CHECK([evaluate(parent, @"document.getElementById('inspector').hidden") boolValue]);
        WKWebView *floating = siteView(parent);
        CHECK(floating.superview == browser.floatingView && NSEqualSizes(floating.superview.frame.size, NSMakeSize(320, 200)));
        CHECK(waitFor(^BOOL { return fullDesktop(floating); }));
        WorkMiniPlayer *player = [floating valueForKey:@"player"];
        NSView *pill = [player valueForKey:@"pill"];
        CHECK(player.superview == parent && !pill.hidden);
        CHECK(fabs(NSMaxX(floating.superview.frame) - (NSWidth(parent.bounds) - 12)) < 1);
        CGFloat feedBottom = [evaluate(parent, @"document.getElementById('feed').getBoundingClientRect().bottom") doubleValue];
        CHECK(fabs((parent.flipped ? NSMaxY(floating.superview.frame) : NSHeight(parent.bounds) - NSMinY(floating.superview.frame)) - feedBottom + 12) <= 1);
        CHECK([evaluate(floating, @"document.getElementById('field').value='kept across docking'") isEqual:@"kept across docking"]);
        NSPoint grip = NSMakePoint(NSMinX(pill.frame) + 8, NSMidY(pill.frame));
        CHECK([player hitTest:[player convertPoint:grip toView:parent]] == player);
        NSRect original = floating.superview.frame;
        drag(player, grip, -75, -35);
        CHECK(fabs(NSMinX(floating.superview.frame) - NSMinX(original) + 75) < 1);
        drag(player, NSMakePoint(NSWidth(player.bounds) - 2, NSMidY(player.bounds)), 32, 0);
        CHECK(NSWidth(floating.superview.frame) == 352 && fabs(NSHeight(floating.superview.frame) - 220) < 1);
        CHECK(waitFor(^BOOL { return fullDesktop(floating); }));
        // A real AppKit click 3/4 across and down should reach the same CSS
        // position after moving and resizing the player.
        CHECK([evaluate(floating, @"addEventListener('click', e => window.hit = [e.clientX, e.clientY], {once:true}); true") boolValue]);
        NSRect display = [floating.superview convertRect:floating.superview.bounds toView:nil];
        NSPoint point = NSMakePoint(NSMinX(display) + NSWidth(display) * .75, NSMinY(display) + NSHeight(display) * .25);
        NSView *hit = [parent hitTest:[parent.superview convertPoint:point fromView:nil]];
        CHECK([hit isDescendantOf:floating]);
        [hit mouseDown:mouse(window, NSEventTypeLeftMouseDown, point)];
        [hit mouseUp:mouse(window, NSEventTypeLeftMouseUp, point)];
        CHECK(waitFor(^BOOL { return [evaluate(floating, @"window.hit && Math.abs(hit[0]-960)<2 && Math.abs(hit[1]-600)<2") boolValue]; }));
        for (NSButton *button in pill.subviews) if ([button.identifier isEqual:@"dock"]) {
            NSPoint center = [button convertPoint:NSMakePoint(NSMidX(button.bounds), NSMidY(button.bounds)) toView:parent];
            CHECK([player hitTest:center] == button);
            [button performClick:nil];
        }
        CHECK(waitFor(^BOOL { return !browser.floatingView && siteView(parent) == floating &&
            [evaluate(parent, @"document.querySelector('.browser-control button:last-of-type')?.textContent") isEqual:@"交还控制"]; }));
        CHECK(!player.superview && [evaluate(floating, @"document.getElementById('field').value") isEqual:@"kept across docking"]);
        CHECK([evaluate(parent, @"document.querySelector('.browser-control button:last-of-type').click(); true") boolValue]);
        CHECK(waitFor(^BOOL { return [evaluate(parent, @"document.querySelector('.browser-control button:last-of-type').textContent") isEqual:@"接管"]; }));
        // A second, manually opened page must never become the CLI's implicit
        // target. Both live views should coexist without a second navigation.
        CHECK([evaluate(parent, [NSString stringWithFormat:@"window.openWorkPreview('%@/manual'); true", site]) boolValue]);
        CHECK(waitFor(^BOOL {
            WKWebView *manual = siteView(parent);
            return browser.floatingView && browser.floatingView == floating.superview && manual != floating && [manual.URL.path isEqual:@"/manual"] && !manual.loading;
        }));
        WKWebView *manual = siteView(parent);
        CHECK(NSWidth(floating.superview.frame) > NSHeight(floating.superview.frame));
        CHECK(waitFor(^BOOL { return fullDesktop(floating); }));
        CHECK([evaluate(floating, @"innerWidth === 1280 && innerHeight === 800") boolValue]);
        CHECK(![[manual valueForKey:@"pointer"] superview] || [[manual valueForKey:@"pointer"] isHidden]);
        __block NSDictionary *target;
        [browser automate:@{@"threadId":@"a", @"turnId":@"t", @"command":@{@"operation":@"evaluate",
            @"expression":@"document.getElementById('field').value"}} reply:^(NSDictionary *value) { target = value; }];
        CHECK(waitFor(^BOOL { return target != nil; }) && [target[@"value"] isEqual:@"kept across docking"]);
        CHECK([evaluate(manual, @"document.getElementById('field').value") isEqual:@""]);
        CHECK([evaluate(parent, @"document.getElementById('showFiles').click();true") boolValue]);
        CHECK(waitFor(^BOOL { return browser.floatingView && browser.floatingView == floating.superview && !manual.superview; }));
        CHECK([evaluate(parent, @"document.getElementById('showBrowser').click();true") boolValue]);
        CHECK(waitFor(^BOOL { return !browser.floatingView && siteView(parent) == floating; }));
        CHECK([evaluate(parent, @"document.querySelector('[aria-label=关闭侧栏]').click();true") boolValue]);
        CHECK(waitFor(^BOOL { return browser.floatingView && browser.floatingView == floating.superview; }));
        CHECK([evaluate(parent, @"document.getElementById('toggleInspector').click();true") boolValue]);
        CHECK(waitFor(^BOOL { return !browser.floatingView && siteView(parent) == floating; }));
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
        // Switch conversations, then detach the workbench as when the user
        // opens the companion. An action must still reach the original page.
        NSDictionary *(^run)(NSDictionary *) = ^NSDictionary *(NSDictionary *command) {
            __block NSDictionary *response;
            [browser automate:@{@"threadId":@"a", @"turnId":@"t", @"command":command}
                        reply:^(NSDictionary *value) { response = value; }];
            return waitFor(^BOOL { return response != nil; }) ? response : nil;
        };
        CHECK([evaluate(floating, @"document.querySelector('button').onclick=()=>window.hits++;window.hits=0; true") boolValue]);
        CHECK([evaluate(parent, @"document.querySelector('.thread[data-thread-id=b]').click();true") boolValue]);
        CHECK(waitFor(^BOOL { return !floating.superview && !siteView(parent); }));
        foreground = NO;
        window.contentView = [[NSView alloc] initWithFrame:parent.bounds];
        CHECK(!parent.window);
        NSDictionary *click = @{@"operation":@"act", @"action":@"click", @"selector":@"button"};
        NSDictionary *response = run(click);
        CHECK(response[@"tabId"] && ![response[@"tabs"][0][@"visible"] boolValue] && !response[@"error"]);
        NSDictionary *capture = run(@{@"operation":@"snapshot", @"includeImage":@YES});
        CHECK([capture[@"png"] length] && !siteView(parent));
        CHECK([evaluate(floating, @"window.hits === 1") boolValue]);
        foreground = YES;
        window.contentView = parent;
        CHECK([evaluate(parent, @"document.querySelector('.thread[data-thread-id=a]').click();true") boolValue]);
        CHECK(waitFor(^BOOL { return siteView(parent) == floating; }));
        CHECK([evaluate(floating, @"window.hits === 1") boolValue]);
        // Reload the trusted document without reloading the actual site.
        // Keep the handoff and never dispatch commands before restoration.
        CHECK([run(@{@"operation":@"handoff"})[@"control"][@"owner"] isEqual:@"human"]);
        [browser beginReload];
        CHECK([run(click)[@"retry"] boolValue]);
        [parent reload];
        CHECK(waitFor(^BOOL { return !parent.loading && [evaluate(parent, @"!!window.first") boolValue]; }));
        CHECK([evaluate(parent, initialState) boolValue]);
        CHECK(waitFor(^BOOL { return browser.floatingView && siteView(parent) == floating; }));
        CHECK([run(@{@"operation":@"status"})[@"tabId"] isEqual:response[@"tabId"]]);
        CHECK([run(click)[@"error"] containsString:@"User has control"]);
        CHECK([evaluate(floating, @"window.hits === 1") boolValue]);
        CHECK([evaluate(parent, @"document.getElementById('showBrowser').click();true") boolValue]);
        CHECK(waitFor(^BOOL { return !browser.floatingView && siteView(parent) == floating; }));
        CHECK([evaluate(parent, @"document.querySelector('.browser-control button:last-of-type').click(); true") boolValue]);
        CHECK([evaluate(parent, @"window.receiveWork({type:'update',state:{revision:2,"
            "projects:[{id:'p',name:'demo',path:'/project'}],providers:{codex:{available:true}},"
            "threads:[{id:'a',projectId:'p',title:'demo',turnId:'t',provider:'codex',draft:'',status:'completed',messages:[]}]}});true") boolValue]);
        CHECK(waitFor(^BOOL { return pointer.hidden; }));
        CHECK(run(click)[@"error"] && [evaluate(floating, @"window.hits === 1") boolValue]);
        [host stop];
        [WorkHostProcess waitForShutdown];
        [browser reset];
        return 0;
    }
}
