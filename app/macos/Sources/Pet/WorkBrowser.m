#import "WorkBrowser.h"
#import "WorkMiniPlayer.h"
#import "algorithms/WorkMiniPlayerLayout.h"
#import "PetBuildConfig.h"
#import "PetHostProcess.h"
#import <math.h>
#import <QuartzCore/QuartzCore.h>

static NSURL *BrowserURL(NSString *text, NSInteger privatePort) {
    if (![text isKindOfClass:NSString.class] || !text.length || text.length > CHONKYFISH_WORK_BROWSER_MAX_URL ||
        [text rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound ||
        [text containsString:@"\\"]) return nil;
    NSURLComponents *parts = [NSURLComponents componentsWithString:text];
    NSString *scheme = parts.scheme.lowercaseString;
    if (!([scheme isEqual:@"https"] || [scheme isEqual:@"http"]) || !parts.host.length ||
        parts.user || parts.password || (parts.port && (parts.port.integerValue < 1 ||
        parts.port.integerValue > UINT16_MAX || parts.port.integerValue == privatePort))) return nil;
    return parts.URL;
}

// Convert DOM client coordinates to AppKit points. Don't let a stale resize
// update or a fabricated viewport place a site over the workbench's toolbar.
NSRect WorkInspectorFrame(NSDictionary *message, WKWebView *parent) {
    for (NSString *key in @[@"x", @"y", @"width", @"height", @"viewportWidth", @"viewportHeight"]) {
        NSNumber *value = message[key];
        if (![value isKindOfClass:NSNumber.class] || value == (__bridge id)kCFBooleanTrue ||
            value == (__bridge id)kCFBooleanFalse || !isfinite(value.doubleValue)) return NSZeroRect;
    }
    CGFloat x = [message[@"x"] doubleValue], y = [message[@"y"] doubleValue];
    CGFloat w = [message[@"width"] doubleValue], h = [message[@"height"] doubleValue];
    CGFloat vw = [message[@"viewportWidth"] doubleValue], vh = [message[@"viewportHeight"] doubleValue];
    NSRect bounds = parent.bounds;
    if (vw <= 0 || vh <= 0 || fabs(vw * parent.pageZoom - NSWidth(bounds)) > 1 ||
        fabs(vh * parent.pageZoom - NSHeight(bounds)) > 1 || w < 1 || h < 1 ||
        x < (vw > 1040 ? 210 : 0) || y < CHONKYFISH_WORK_INSPECTOR_TOOLBAR_HEIGHT ||
        x + w > vw + 1 || y + h > vh + 1) return NSZeroRect;
    CGFloat sx = NSWidth(bounds) / vw, sy = NSHeight(bounds) / vh;
    NSRect frame = NSMakeRect(NSMinX(bounds) + x * sx,
        NSMinY(bounds) + (parent.isFlipped ? y : vh - y - h) * sy, w * sx, h * sy);
    return NSIntersectionRect(frame, bounds);
}

// One click-through surface per tab. Only the isolated automation world
// can publish pointer events. The website and its screenshots stay untouched.
@interface AgentPointer : NSView <WKScriptMessageHandlerWithReply>
- (void)place:(NSRect)frame zoom:(CGFloat)zoom owner:(NSString *)owner;
- (void)setOwner:(NSString *)owner;
@end

@implementation AgentPointer {
    CAShapeLayer *_arrow;
    CALayer *_pulse;
    CGPoint _point;
    CGFloat _zoom;
    BOOL _agent, _human, _positioned;
    NSUInteger _sequence;
}

- (BOOL)isFlipped { return YES; }
- (NSView *)hitTest:(NSPoint)point { return nil; }
- (instancetype)initWithFrame:(NSRect)frame {
    if ((self = [super initWithFrame:frame])) {
        self.wantsLayer = YES;
        self.layer.masksToBounds = YES;
        self.hidden = YES;
        CGColorRef blue = [NSColor colorWithSRGBRed:.06 green:.38 blue:.97 alpha:1].CGColor;
        _pulse = [CALayer layer];
        _pulse.bounds = CGRectMake(0, 0, 36, 36);
        _pulse.cornerRadius = 18;
        _pulse.borderColor = blue;
        _pulse.borderWidth = 2;
        _pulse.backgroundColor = [[NSColor colorWithCGColor:blue] colorWithAlphaComponent:.18].CGColor;
        _pulse.opacity = 0;
        [self.layer addSublayer:_pulse];
        _arrow = [CAShapeLayer layer];
        _arrow.bounds = CGRectMake(0, 0, 26, 26);
        _arrow.anchorPoint = CGPointMake(2.0 / 26, 2.0 / 26);
        _arrow.fillColor = blue;
        _arrow.strokeColor = NSColor.whiteColor.CGColor;
        _arrow.lineWidth = 1.8;
        _arrow.lineJoin = kCALineJoinRound;
        _arrow.shadowOffset = CGSizeMake(0, 1);
        _arrow.shadowRadius = 2;
        _arrow.shadowOpacity = .45;
        NSBezierPath *shape = [NSBezierPath bezierPath];
        [shape moveToPoint:NSMakePoint(2, 2)];
        [shape lineToPoint:NSMakePoint(23, 10.5)];
        [shape lineToPoint:NSMakePoint(13, 13)];
        [shape lineToPoint:NSMakePoint(10.5, 23)];
        [shape closePath];
        _arrow.path = shape.CGPath;
        [self.layer addSublayer:_arrow];
    }
    return self;
}

- (void)setOwner:(NSString *)owner {
    BOOL agent = [owner isEqual:@"agent"], human = [owner isEqual:@"human"];
    if (_agent != agent || _human != human) {
        ++_sequence;
        [_pulse removeAllAnimations];
        [_arrow removeAllAnimations];
    }
    _agent = agent;
    _human = human;
    self.hidden = !agent && !human;
    if (self.hidden) _positioned = NO;
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    // Show a parked cursor even while the agent is reading its first snapshot.
    // Idle time between tool calls can be many seconds.
    CGFloat w = NSWidth(self.bounds), h = NSHeight(self.bounds);
    CGPoint p = CGPointMake(_point.x * _zoom, _point.y * _zoom);
    if (!_positioned || !CGRectContainsPoint(self.bounds, p)) {
        p = CGPointMake(MAX(0, w - 38), MAX(0, h - 38));
    }
    _arrow.position = p;
    _arrow.opacity = human ? .18 : 1;
    [self orientAt:p];
    [CATransaction commit];
}

- (void)place:(NSRect)frame zoom:(CGFloat)zoom owner:(NSString *)owner {
    self.frame = frame;
    _zoom = zoom;
    [self setOwner:owner];
}

- (void)orientAt:(CGPoint)p {
    // Keep the tip at the actual hotspot even at the viewport edges.
    _arrow.affineTransform = CGAffineTransformMakeScale(p.x > NSWidth(self.bounds) - 24 ? -1 : 1,
                                                        p.y > NSHeight(self.bounds) - 24 ? -1 : 1);
}

- (void)ping:(BOOL)reduced {
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    _pulse.position = _arrow.position;
    CAAnimationGroup *ping = [CAAnimationGroup animation];
    ping.duration = .75;
    CABasicAnimation *fade = [CABasicAnimation animationWithKeyPath:@"opacity"];
    fade.fromValue = @1;
    fade.toValue = @0;
    fade.duration = ping.duration;
    CABasicAnimation *grow = [CABasicAnimation animationWithKeyPath:@"transform.scale"];
    grow.fromValue = reduced ? @1 : @.45;
    grow.toValue = reduced ? @1 : @1.6;
    grow.duration = ping.duration;
    ping.animations = @[fade, grow];
    [_pulse addAnimation:ping forKey:@"click"];
    [CATransaction commit];
}

- (void)viewDidMoveToSuperview {
    [super viewDidMoveToSuperview];
    if (!self.superview) ++_sequence;
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message
                 replyHandler:(void (^)(id, NSString *))reply {
    NSDictionary *event = message.body;
    if (!message.frameInfo.mainFrame || ![event isKindOfClass:NSDictionary.class] ||
        !_agent || !self.superview || !self.window.visible) {
        reply(nil, @"Browser no longer under agent control.");
        return;
    }
    _point = CGPointMake([event[@"x"] doubleValue], [event[@"y"] doubleValue]);
    _positioned = YES;
    CGPoint p = CGPointMake(_point.x * _zoom, _point.y * _zoom);
    BOOL click = [event[@"phase"] isEqual:@"click"];
    BOOL reduced = NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
    BOOL move = !reduced && !CGPointEqualToPoint(_arrow.position, p);
    NSUInteger sequence = ++_sequence;
    // Let the user see the pointer arrive before the DOM action navigates
    // away or removes the target. A handoff cancels the delayed action.
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    [CATransaction setCompletionBlock:^{
        if (self->_sequence != sequence || !self->_agent || !self.window.visible) {
            reply(nil, @"Browser control changed before the action.");
            return;
        }
        if (click) [self ping:reduced];
        reply(@YES, nil);
    }];
    if (move) {
        CABasicAnimation *travel = [CABasicAnimation animationWithKeyPath:@"position"];
        travel.fromValue = [NSValue valueWithPoint:_arrow.position];
        travel.toValue = [NSValue valueWithPoint:p];
        travel.duration = .2;
        travel.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
        [_arrow addAnimation:travel forKey:@"move"];
    }
    _arrow.position = p;
    [self orientAt:p];
    [CATransaction commit];
}
@end

@interface BrowserTab : WKWebView
@property(strong) AgentPointer *pointer;
@property(strong) WorkMiniPlayer *player;
@property(copy) NSString *owner;
@property(copy) NSString *tabKey;
@property(copy) NSURL *requested;
@property(copy) NSString *issue;
@property(copy) NSDictionary *lastState;
@property BOOL pending;
@property BOOL queued;
@property(copy) NSArray<NSURL *> *upload;
@end

@implementation BrowserTab
- (void)place:(NSRect)slot source:(NSSize)source {
    // HostedBrowserWebview sizes the guest first, then transforms the whole
    // surface. AppKit's frame / bounds mapping also inverts real mouse events.
    // pageZoom would reflow the document and leave native controls oversized.
    NSView *surface = self.superview;
    NSRect frame = WorkBrowserFit(slot, source);
    CGFloat scale = NSWidth(frame) / source.width;
    surface.frame = frame;
    surface.bounds = (NSRect){NSZeroPoint, source};
    self.frame = (NSRect){NSZeroPoint, source};
    BOOL floating = self.player.superview != nil;
    surface.layer.cornerRadius = floating ? 12 / scale : 0;
    surface.layer.borderWidth = floating ? 1 / scale : 0;
    self.pointer.layer.cornerRadius = floating ? 12 : 0;
    [self.pointer place:frame zoom:scale owner:self.owner];
}

// Only allow text editing in the context menu, never system browser or download actions.
- (void)willOpenMenu:(NSMenu *)menu withEvent:(NSEvent *)event {
    [super willOpenMenu:menu withEvent:event];
    for (NSMenuItem *item in menu.itemArray) {
        if (item.action != @selector(copy:) && item.action != @selector(paste:) &&
            item.action != @selector(cut:) && item.action != @selector(selectAll:)) [menu removeItem:item];
    }
}
@end

@interface WorkBrowser () <WKNavigationDelegate, WKUIDelegate>
@end

@implementation WorkBrowser {
    __weak WKWebView *_parent;
    BOOL (^_foreground)(void);
    NSMutableDictionary<NSString *, BrowserTab *> *_tabs;
    BrowserTab *_current, *_floating;
    WKContentRuleList *_rules;
    BOOL _compiling;
}

- (instancetype)initWithWebView:(WKWebView *)parent foreground:(BOOL (^)(void))foreground {
    if ((self = [super init])) {
        _parent = parent;
        _foreground = [foreground copy];
        _tabs = [NSMutableDictionary dictionary];
        [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(hostStopped:)
            name:ChonkyFishHostStoppedNotification object:PetHostProcess.shared];
    }
    return self;
}

- (void)hostStopped:(NSNotification *)note {
    [self reset];
    _rules = nil;
}

// Report navigation state, including pushState and asynchronous title changes.
// Untrusted strings are passed as WebKit arguments and never interpolated into JS.
- (void)changed:(BrowserTab *)web {
    if (web.queued) return;
    web.queued = YES;
    dispatch_async(dispatch_get_main_queue(), ^{
        web.queued = NO;
        if (self->_tabs[web.tabKey] != web) return;
        NSString *title = web.title ?: @"";
        if (title.length > CHONKYFISH_WORK_MAX_REQUEST_ID) {
            title = [title substringToIndex:CHONKYFISH_WORK_MAX_REQUEST_ID];
            if (![title canBeConvertedToEncoding:NSUTF8StringEncoding]) title = [title substringToIndex:title.length - 1];
        }
        NSMutableDictionary *state = [@{@"tab":web.tabKey, @"title":title,
            @"url":(web.issue || web.pending ? web.requested : web.URL ?: web.requested).absoluteString ?: @"",
            @"loading":@(web.pending || web.loading), @"canGoBack":@(web.canGoBack),
            @"canGoForward":@(web.canGoForward)} mutableCopy];
        if (web.issue) state[@"error"] = web.issue;
        if ([state isEqual:web.lastState]) return;
        web.lastState = state;
        [self->_parent callAsyncJavaScript:@"window.workBrowserChanged?.(state)" arguments:@{@"state":state}
            inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
    });
}

- (void)observeValueForKeyPath:(NSString *)keyPath ofObject:(id)object change:(NSDictionary *)change context:(void *)context {
    [self changed:object];
}

- (void)observe:(BrowserTab *)web enabled:(BOOL)enabled {
    for (NSString *key in @[@"URL", @"title", @"loading", @"canGoBack", @"canGoForward"]) {
        if (enabled) [web addObserver:self forKeyPath:key options:0 context:NULL];
        else [web removeObserver:self forKeyPath:key];
    }
}

- (NSView *)floatingView { return _floating.superview; }

- (BOOL)presented:(WKWebView *)web {
    return web && (web == _current || web == _floating);
}

- (void)detach:(BrowserTab *)web {
    if (![self presented:web]) return;
    web.upload = nil;
    NSWindow *window = web.window;
    NSView *focus = (NSView *)window.firstResponder;
    if ([focus isKindOfClass:NSView.class] && [focus isDescendantOf:web]) [window makeFirstResponder:_parent];
    [web pauseAllMediaPlaybackWithCompletionHandler:nil];
    [web.player removeFromSuperview];
    [web.pointer removeFromSuperview];
    [web.superview removeFromSuperview];
    [web removeFromSuperview];
    if (_floating == web) _floating = nil;
    if (_current == web) _current = nil;
}

- (void)hide {
    [self detach:_current];
    [self detach:_floating];
}

- (void)close:(BrowserTab *)web {
    [self detach:web];
    [self observe:web enabled:NO];
    web.navigationDelegate = nil;
    web.UIDelegate = nil;
    [web stopLoading];
    [_tabs removeObjectForKey:web.tabKey];
}

- (void)reset {
    for (BrowserTab *web in _tabs.allValues) [self close:web];
}

- (void)dealloc {
    [NSNotificationCenter.defaultCenter removeObserver:self];
    [self reset];
}

// Filter all requests, not only top-level navigations. Match the companion's
// private port regardless of host spelling, including aliases for loopback.
- (void)prepareRules {
    if (_compiling || _rules) return;
    NSInteger port = PetHostProcess.shared.currentPort;
    _compiling = YES;
    NSString *json = [NSString stringWithFormat:
        @"[{\"trigger\":{\"url-filter\":\"^[a-z]+://[^/]+:%ld\"},\"action\":{\"type\":\"block\"}}]", (long)port];
    __weak WorkBrowser *weakSelf = self;
    [WKContentRuleListStore.defaultStore compileContentRuleListForIdentifier:@"ChonkyFishWorkBrowser"
        encodedContentRuleList:json completionHandler:^(WKContentRuleList *rules, NSError *error) {
        WorkBrowser *browser = weakSelf;
        if (!browser) return;
        browser->_compiling = NO;
        if (port != PetHostProcess.shared.currentPort) {
            if (browser->_tabs.count) [browser prepareRules];
            return;
        }
        browser->_rules = rules;
        for (BrowserTab *web in browser->_tabs.allValues) {
            if (rules) [web.configuration.userContentController addContentRuleList:rules];
            if (!web.pending) continue;
            web.pending = NO;
            if (rules) [web loadRequest:[NSURLRequest requestWithURL:web.requested]];
            else web.issue = @"未能启用浏览器隔离，请重试。";
            [browser changed:web];
        }
    }];
}

- (void)navigate:(BrowserTab *)web url:(NSURL *)url {
    web.requested = url;
    web.issue = nil;
    web.pending = !_rules;
    if (_rules) [web loadRequest:[NSURLRequest requestWithURL:url]];
    else [self prepareRules];
    [self changed:web];
}

- (WorkMiniPlayer *)playerForTab:(BrowserTab *)web {
    if (web.player) return web.player;
    WorkMiniPlayer *player = [[WorkMiniPlayer alloc] initWithFrame:NSZeroRect];
    __weak BrowserTab *weakWeb = web;
    __weak WorkBrowser *weakSelf = self;
    player.place = ^(NSRect frame, NSSize source) { [weakWeb place:frame source:source]; };
    player.command = ^(NSString *action) {
        WorkBrowser *browser = weakSelf;
        BrowserTab *tab = weakWeb;
        if (!browser || !tab || browser->_floating != tab || !browser->_foreground()) return;
        [browser->_parent callAsyncJavaScript:@"window.workMiniPlayerAction?.(tab, action)"
            arguments:@{@"tab":tab.tabKey, @"action":action} inFrame:nil
            inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
    };
    web.player = player;
    return player;
}

- (void)present:(BrowserTab *)web floating:(BOOL)floating {
    BrowserTab *old = floating ? _floating : _current;
    if (old == web) return;
    [self detach:old];
    if (web == _current) _current = nil;
    if (web == _floating) _floating = nil;
    [web.player removeFromSuperview];
    // A second panel page must stay underneath the mini player, including
    // on smaller windows where the inspector overlays the conversation.
    if (!web.superview) {
        NSView *surface = [[NSView alloc] initWithFrame:NSZeroRect];
        surface.wantsLayer = YES;
        surface.autoresizesSubviews = NO;
        surface.layer.masksToBounds = YES;
        surface.layer.borderColor = [NSColor colorWithWhite:0 alpha:.15].CGColor;
        [_parent addSubview:surface positioned:_floating ? NSWindowBelow : NSWindowAbove relativeTo:_floating.player.backdrop];
        [surface addSubview:web];
        [_parent addSubview:web.pointer positioned:NSWindowAbove relativeTo:surface];
    }
    if (floating) {
        _floating = web;
        WorkMiniPlayer *player = [self playerForTab:web];
        [_parent addSubview:player.backdrop positioned:NSWindowBelow relativeTo:web.superview];
        [_parent addSubview:player positioned:NSWindowAbove relativeTo:web.pointer];
    } else _current = web;
    web.lastState = nil;
    [self changed:web];
}

- (void)handle:(NSDictionary *)body reply:(void (^)(id, NSString *))reply {
    NSString *action = body[@"action"], *key = body[@"tab"];
    BOOL floating = body[@"floating"] == (__bridge id)kCFBooleanTrue;
    if ([action isEqual:@"hide"]) {
        BrowserTab *shown = floating ? _floating : _current;
        if (!key) [self hide];
        else if ([shown.tabKey isEqual:key]) [self detach:shown];
        reply(@YES, nil);
        return;
    }
    if (![key isKindOfClass:NSString.class] || !key.length || key.length > CHONKYFISH_WORK_MAX_REQUEST_ID ||
        [key rangeOfString:@"[^a-zA-Z0-9_.:-]" options:NSRegularExpressionSearch].location != NSNotFound) {
        reply(nil, @"标签无效"); return;
    }
    BrowserTab *web = _tabs[key];
    if ([action isEqual:@"close"]) {
        if (web) [self close:web];
        reply(@YES, nil);
        return;
    }
    WKWebView *parent = _parent;
    NSInteger port = PetHostProcess.shared.currentPort;
    if (!parent || !_foreground() || !port) { reply(nil, @"请先回到工作台"); return; }
    BOOL show = [action isEqual:@"show"];
    if (!show && ![self presented:web]) { reply(nil, @"请先打开标签"); return; }
    if ([action isEqual:@"control"]) {
        web.owner = body[@"owner"];
        [web.pointer setOwner:web.owner];
        [web.player setHuman:[web.owner isEqual:@"human"]];
    } else if (show || [action isEqual:@"navigate"]) {
        NSURL *url = BrowserURL(body[@"url"], port);
        if (!url) { reply(nil, @"仅支持有效的 HTTP 或 HTTPS 网页地址"); return; }
        if (show) {
            NSRect frame = WorkInspectorFrame(body, parent);
            if (NSIsEmptyRect(frame)) { reply(nil, @"浏览器尺寸已变更"); return; }
            // T3's unattached fill viewport. A device preset or explicit size
            // takes precedence on both surfaces, including after docking.
            NSSize size = floating ? NSMakeSize(1280, 800) : frame.size;
            NSDictionary *source = body[@"source"];
            if (source && ![source isEqual:NSNull.null]) {
                if (![source isKindOfClass:NSDictionary.class] ||
                    ![source[@"width"] isKindOfClass:NSNumber.class] || ![source[@"height"] isKindOfClass:NSNumber.class]) {
                    reply(nil, @"无效的网页尺寸"); return;
                }
                size = NSMakeSize([source[@"width"] doubleValue], [source[@"height"] doubleValue]);
                if (size.width != floor(size.width) || size.height != floor(size.height) ||
                    MIN(size.width, size.height) < CHONKYFISH_WORK_BROWSER_MIN_DIMENSION ||
                    MAX(size.width, size.height) > CHONKYFISH_WORK_BROWSER_MAX_DIMENSION ||
                    size.width * size.height > CHONKYFISH_WORK_BROWSER_MAX_AREA) {
                    reply(nil, @"无效的网页尺寸"); return;
                }
            }
            BOOL created = !web;
            if (!web) {
                if (_tabs.count >= CHONKYFISH_WORK_BROWSER_MAX_TABS) {
                    reply(nil, @"请先关闭部分浏览器标签"); return;
                }
                WKWebViewConfiguration *configuration = [WKWebViewConfiguration new];
                configuration.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
                configuration.preferences.javaScriptCanOpenWindowsAutomatically = NO;
                configuration.preferences.inactiveSchedulingPolicy = WKInactiveSchedulingPolicySuspend;
                if (_rules) [configuration.userContentController addContentRuleList:_rules];
                AgentPointer *pointer = [[AgentPointer alloc] initWithFrame:frame];
                [configuration.userContentController addScriptMessageHandlerWithReply:pointer
                    contentWorld:WKContentWorld.defaultClientWorld name:@"agentPointer"];
                web = [[BrowserTab alloc] initWithFrame:(NSRect){NSZeroPoint, size} configuration:configuration];
                web.pointer = pointer;
                web.tabKey = key;
                web.navigationDelegate = self;
                web.UIDelegate = self;
                _tabs[key] = web;
                [self observe:web enabled:YES];
            }
            web.owner = body[@"owner"];
            [self present:web floating:floating];
            if (floating) {
                [web.player setHuman:[web.owner isEqual:@"human"]];
                [web.player layoutInCanvas:frame source:size];
            } else [web place:frame source:size];
            NSString *scheme = body[@"colorScheme"];
            web.appearance = [scheme isEqual:@"dark"] ? [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua] :
                [scheme isEqual:@"light"] ? [NSAppearance appearanceNamed:NSAppearanceNameAqua] : nil;
            if (created) [self navigate:web url:url];
        } else [self navigate:web url:url];
    } else if ([action isEqual:@"reload"]) {
        if (web.issue || !web.URL) [self navigate:web url:web.requested];
        else [web reload];
    } else if ([action isEqual:@"stop"]) {
        web.pending = NO;
        [web stopLoading];
        [self changed:web];
    } else if ([action isEqual:@"back"]) {
        if (web.canGoBack) [web goBack];
    } else if ([action isEqual:@"forward"]) {
        if (web.canGoForward) [web goForward];
    } else { reply(nil, @"未知的浏览器操作"); return; }
    reply(@YES, nil);
}

// Resolve the target via the trusted panel, then dispatch only to that tab's
// separate WebKit instance. No website receives a reference to the host.
- (void)automate:(NSDictionary *)request reply:(void (^)(NSDictionary *))reply {
    NSDictionary *command = request[@"command"];
    NSString *op = command[@"operation"];
    if (!_parent || !_foreground() || ![op isKindOfClass:NSString.class]) {
        reply(@{@"error":@"Open the workbench for this conversation."});
        return;
    }
    if (([op isEqual:@"navigate"] || ([op isEqual:@"open"] && command[@"url"])) &&
        !BrowserURL(command[@"url"], PetHostProcess.shared.currentPort)) {
        reply(@{@"error":@"Invalid browser URL."});
        return;
    }
    [_parent callAsyncJavaScript:@"return await window.workBrowserTarget(request)" arguments:@{@"request":request}
        inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:^(id value, NSError *err) {
        if (err || ![value isKindOfClass:NSDictionary.class]) {
            reply(@{@"error":@"Browser target unavailable."});
            return;
        }
        NSMutableDictionary *state = [value mutableCopy];
        if (state[@"error"] || [state[@"pending"] boolValue] || [state[@"closed"] boolValue]) {
            reply(state);
            return;
        }
        BrowserTab *web = self->_tabs[state[@"tabId"]];
        BOOL same = [self presented:web];
        if (same) {
            // The first action may target a manually opened tab before the
            // workbench has painted its change of control.
            if (![op isEqual:@"status"]) {
                web.owner = state[@"control"][@"owner"];
                [web.pointer setOwner:web.owner];
                [web.player setHuman:[web.owner isEqual:@"human"]];
            }
            state[@"viewport"] = @{@"width":@(round(NSWidth(web.bounds))),
                                  @"height":@(round(NSHeight(web.bounds)))};
        }
        if ([@[@"status", @"open", @"navigate", @"handoff"] containsObject:op]) {
            reply(state);
            return;
        }
        if (!same || !self->_foreground()) {
            reply(@{@"error":@"Browser tab changed or hidden."});
            return;
        }
        if ([op isEqual:@"act"] && [@[@"back",@"forward",@"reload"] containsObject:command[@"action"]]) {
            [self handle:@{@"action":command[@"action"], @"tab":web.tabKey} reply:^(id ok, NSString *error) {
                reply(error ? @{@"error":error} : @{@"tabId":web.tabKey, @"done":@YES});
            }];
            return;
        }
        [self performOperation:command inTab:web state:state reply:reply];
    }];
}

- (void)performOperation:(NSDictionary *)command inTab:(BrowserTab *)web state:(NSMutableDictionary *)state
                   reply:(void (^)(NSDictionary *))reply {
    BOOL evaluate = [command[@"operation"] isEqual:@"evaluate"];
    BOOL upload = [command[@"operation"] isEqual:@"act"] && [command[@"action"] isEqual:@"upload"];
    if (upload) {
        NSMutableArray *files = [NSMutableArray array];
        for (NSString *path in command[@"paths"]) [files addObject:[NSURL fileURLWithPath:path isDirectory:NO]];
        web.upload = files.count ? files : nil;
    }
    NSString *source;
    NSDictionary *args;
    WKContentWorld *world;
    if (evaluate) {
        NSString *expression = command[@"expression"];
        if (![expression isKindOfClass:NSString.class] || !expression.length) {
            reply(@{@"error":@"Expected a JavaScript expression."}); return;
        }
        // This is the unprivileged website world only. The caller explicitly
        // requested JS, just as with preview_evaluate.
        source = [NSString stringWithFormat:@"const value = await (\n%@\n); return JSON.stringify({value:value ?? null})", expression];
        world = WKContentWorld.pageWorld;
        args = @{};
    } else {
        source = @"return (\n" CHONKYFISH_WORK_BROWSER_SCRIPT "\n)(command, " CHONKYFISH_WORK_BROWSER_LIMITS ", generation)";
        world = WKContentWorld.defaultClientWorld;
        args = @{@"command":command, @"generation":state[@"control"][@"generation"] ?: @0};
    }
    [web callAsyncJavaScript:source arguments:args inFrame:nil inContentWorld:world completionHandler:^(id answer, NSError *error) {
        if (upload && web.upload) {
            web.upload = nil;
            if (!error && ![answer[@"pending"] boolValue]) { reply(@{@"error":@"File picker did not open."}); return; }
        }
        if (![self presented:web] || !self->_foreground()) { reply(@{@"error":@"Browser tab changed."}); return; }
        if (evaluate && [answer isKindOfClass:NSString.class]) {
            NSData *data = [answer dataUsingEncoding:NSUTF8StringEncoding];
            if (data.length > CHONKYFISH_WORK_MAX_BROWSER_BYTES) { reply(@{@"error":@"Evaluation result too large."}); return; }
            answer = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
        }
        if (error || ![answer isKindOfClass:NSDictionary.class]) {
            NSString *detail = error.userInfo[@"WKJavaScriptExceptionMessage"] ?: error.localizedDescription;
            reply(@{@"error":detail ?: @"Cannot perform browser operation."});
            return;
        }
        if (evaluate) state[@"value"] = answer[@"value"] ?: NSNull.null;
        else [state addEntriesFromDictionary:answer];
        if (![command[@"operation"] isEqual:@"snapshot"] ||
            !(command[@"save"] == (__bridge id)kCFBooleanTrue || command[@"includeImage"] == (__bridge id)kCFBooleanTrue)) {
            reply(state);
            return;
        }
        WKSnapshotConfiguration *capture = [WKSnapshotConfiguration new];
        capture.snapshotWidth = @(MIN(NSWidth(web.bounds), CHONKYFISH_WORK_BROWSER_WIDTH));
        [web takeSnapshotWithConfiguration:capture completionHandler:^(NSImage *image, NSError *error) {
            if (error || !image || ![self presented:web] || !self->_foreground()) { reply(@{@"error":@"Screenshot unavailable."}); return; }
            NSBitmapImageRep *bitmap = [NSBitmapImageRep imageRepWithData:image.TIFFRepresentation];
            NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            if (!png.length || png.length > CHONKYFISH_WORK_MAX_IMAGE_BYTES) { reply(@{@"error":@"Screenshot too large."}); return; }
            state[@"png"] = [png base64EncodedStringWithOptions:0];
            state[@"imageWidth"] = @(bitmap.pixelsWide);
            state[@"imageHeight"] = @(bitmap.pixelsHigh);
            reply(state);
        }];
    }];
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action
        decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    NSURL *url = action.request.URL;
    BOOL safe = BrowserURL(url.absoluteString, PetHostProcess.shared.currentPort) != nil && !action.shouldPerformDownload;
    // Route a deliberate new-tab link into the same tab. Never create a popup.
    if (!action.targetFrame) {
        decide(WKNavigationActionPolicyCancel);
        if (safe && action.navigationType == WKNavigationTypeLinkActivated &&
            [action.request.HTTPMethod isEqual:@"GET"] && [self presented:web] && _foreground())
            [web loadRequest:action.request];
        return;
    }
    if (!action.targetFrame.isMainFrame && [url.absoluteString isEqual:@"about:blank"]) safe = YES;
    decide(safe ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationResponse:(WKNavigationResponse *)response
        decisionHandler:(void (^)(WKNavigationResponsePolicy))decide {
    NSURLResponse *resource = response.response;
    NSString *disposition = [resource isKindOfClass:NSHTTPURLResponse.class]
        ? [(NSHTTPURLResponse *)resource valueForHTTPHeaderField:@"Content-Disposition"] : nil;
    BOOL attachment = [[disposition stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet]
        .lowercaseString hasPrefix:@"attachment"];
    decide(response.canShowMIMEType && !attachment ? WKNavigationResponsePolicyAllow : WKNavigationResponsePolicyCancel);
}

- (void)webView:(WKWebView *)web didStartProvisionalNavigation:(WKNavigation *)navigation {
    BrowserTab *tab = (BrowserTab *)web;
    tab.issue = nil;
    if (web.URL) tab.requested = web.URL;
    [self changed:tab];
}

- (void)webView:(WKWebView *)web didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if ([error.domain isEqual:NSURLErrorDomain] && error.code == NSURLErrorCancelled) return;
    BrowserTab *tab = (BrowserTab *)web;
    tab.issue = error.localizedDescription;
    [self changed:tab];
}

- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    [self webView:web didFailNavigation:navigation withError:error];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)web {
    BrowserTab *tab = (BrowserTab *)web;
    tab.issue = @"网页进程已退出，刷新后重试。";
    [self changed:tab];
}

- (void)webView:(WKWebView *)web runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
        initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))completion {
    BrowserTab *tab = (BrowserTab *)web;
    NSArray *files = tab.upload;
    tab.upload = nil;
    completion([self presented:tab] && _foreground() && frame.isMainFrame &&
        (parameters.allowsMultipleSelection || files.count == 1) ? files : nil);
}

- (void)webView:(WKWebView *)web requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)origin
        initiatedByFrame:(WKFrameInfo *)frame type:(WKMediaCaptureType)type
        decisionHandler:(void (^)(WKPermissionDecision))decide {
    decide(WKPermissionDecisionDeny);
}
@end
