#import "WorkBrowser.h"
#import "algorithms/WorkInspectorFrame.h"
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

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message
                 replyHandler:(void (^)(id, NSString *))reply {
    NSDictionary *event = message.body;
    if (!message.frameInfo.mainFrame || ![event isKindOfClass:NSDictionary.class] ||
        !_agent) {
        reply(nil, @"Browser no longer under agent control.");
        return;
    }
    _point = CGPointMake([event[@"x"] doubleValue], [event[@"y"] doubleValue]);
    _positioned = YES;
    // An offscreen action has no cursor animation to wait for. Preserve the
    // last position so the pointer is correct when this tab is shown again.
    if (!self.window.visible) { reply(@YES, nil); return; }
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
        if (self->_sequence != sequence || !self->_agent) {
            reply(nil, @"Browser control changed before the action.");
            return;
        }
        if (click && self.window.visible) [self ping:reduced];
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
@property(nonatomic, copy) NSString *owner;
@property(nonatomic) BOOL idle;
@property(copy) NSString *tabKey;
@property(copy) NSURL *requested;
@property(copy) NSString *issue;
@property(copy) NSDictionary *lastState;
@property(copy) NSDictionary *target;
@property NSRect floatingCanvas;
@property NSSize floatingSource;
@property BOOL pending;
@property BOOL queued;
@property BOOL desktopProbe;
@property(copy) NSArray<NSURL *> *upload;
@property(copy) void (^onInteract)(void);
@property CFTimeInterval lastInteractAt;
@end

@implementation BrowserTab
- (void)notifyInteraction {
    if (!self.onInteract || self.player.superview != nil) return;
    CFTimeInterval now = CACurrentMediaTime();
    if (now - self.lastInteractAt < 0.12) return;
    self.lastInteractAt = now;
    self.onInteract();
}

- (void)mouseDown:(NSEvent *)event {
    [self notifyInteraction];
    [super mouseDown:event];
}

- (void)scrollWheel:(NSEvent *)event {
    [self notifyInteraction];
    [super scrollWheel:event];
}

- (BOOL)becomeFirstResponder {
    BOOL ok = [super becomeFirstResponder];
    if (ok) [self notifyInteraction];
    return ok;
}
- (void)updateSchedulingPolicy {
    BOOL controlled = [_owner isEqual:@"agent"] && !_idle;
    self.configuration.preferences.inactiveSchedulingPolicy = controlled ?
        WKInactiveSchedulingPolicyNone : WKInactiveSchedulingPolicySuspend;
}

- (void)setIdle:(BOOL)idle {
    if (_idle == idle) return;
    _idle = idle;
    [self updateSchedulingPolicy];
}

- (void)setOwner:(NSString *)owner {
    if ([_owner isEqual:owner]) return;
    _owner = [owner copy];
    [self updateSchedulingPolicy];
    if (![_owner isEqual:@"agent"]) self.upload = nil;
    [self.pointer setOwner:owner];
    [self.player setHuman:[owner isEqual:@"human"]];
}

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
    NSMutableArray<BrowserTab *> *_floatingStack;
    NSMutableSet<NSString *> *_inflight;
    BrowserTab *_current, *_floating;
    WKContentRuleList *_rules;
    BOOL _compiling, _restoring;
}

- (instancetype)initWithWebView:(WKWebView *)parent automation:(BOOL)automation foreground:(BOOL (^)(void))foreground {
    if ((self = [super init])) {
        _parent = parent;
        _automation = automation;
        _foreground = [foreground copy];
        _tabs = [NSMutableDictionary dictionary];
        _floatingStack = [NSMutableArray array];
        _inflight = [NSMutableSet set];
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
    [_floatingStack removeAllObjects];
    [self detach:_current];
    [self detach:_floating];
}

- (void)restoreFloatingTop {
    BrowserTab *next = _floatingStack.lastObject;
    if (!next || next == _floating || _tabs[next.tabKey] != next) return;
    if (NSIsEmptyRect(next.floatingCanvas) || next.floatingSource.width <= 0 || next.floatingSource.height <= 0) return;
    [self present:next floating:YES];
    [next.player setHuman:[next.owner isEqual:@"human"]];
    [next.player layoutInCanvas:next.floatingCanvas source:next.floatingSource];
}

- (void)close:(BrowserTab *)web {
    BOOL wasFloating = (_floating == web);
    [_floatingStack removeObject:web];
    web.idle = NO;
    web.owner = @"unclaimed";
    [self detach:web];
    [self observe:web enabled:NO];
    web.navigationDelegate = nil;
    web.UIDelegate = nil;
    [web stopLoading];
    [_tabs removeObjectForKey:web.tabKey];
    if (wasFloating) [self restoreFloatingTop];
}

- (void)beginReload {
    [self hide];
    [_inflight removeAllObjects];
    _restoring = _automation;
    for (BrowserTab *web in _tabs.allValues) if (!web.target) [self close:web];
}

- (void)reset {
    _restoring = NO;
    [_inflight removeAllObjects];
    [_floatingStack removeAllObjects];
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
        if (web.pointer) [_parent addSubview:web.pointer positioned:NSWindowAbove relativeTo:surface];
    }
    if (floating) {
        [_floatingStack removeObject:web];
        [_floatingStack addObject:web];
        _floating = web;
        WorkMiniPlayer *player = [self playerForTab:web];
        [_parent addSubview:player.backdrop positioned:NSWindowBelow relativeTo:web.superview];
        [_parent addSubview:player positioned:NSWindowAbove relativeTo:web.pointer];
    } else {
        BOOL wasFloating = [_floatingStack containsObject:web];
        [_floatingStack removeObject:web];
        _current = web;
        if (wasFloating && !_floating) [self restoreFloatingTop];
    }
    web.lastState = nil;
    [self changed:web];
}

+ (BOOL)requiresAutomation:(NSDictionary *)body {
    return body[@"floating"] == (__bridge id)kCFBooleanTrue || [body[@"action"] isEqual:@"control"] ||
        [body[@"action"] isEqual:@"prepare"] || [body[@"action"] isEqual:@"restore"];
}

- (void)handle:(NSDictionary *)body reply:(void (^)(id, NSString *))reply {
    NSString *action = body[@"action"], *key = body[@"tab"];
    BOOL floating = body[@"floating"] == (__bridge id)kCFBooleanTrue;
    if (!_automation && [WorkBrowser requiresAutomation:body]) {
        reply(nil, @"网页自动化未启用。"); return;
    }
    if ([action isEqual:@"restore"]) {
        NSMutableArray *tabs = [NSMutableArray array];
        if (_restoring) for (BrowserTab *web in _tabs.allValues) {
            NSMutableDictionary *tab = [web.target mutableCopy];
            if (web.lastState) [tab addEntriesFromDictionary:web.lastState];
            tab[@"key"] = web.tabKey;
            tab[@"human"] = @([web.owner isEqual:@"human"]);
            if (!tab[@"url"]) tab[@"url"] = web.requested.absoluteString;
            [tabs addObject:tab];
        }
        _restoring = NO;
        reply(tabs, nil);
        return;
    }
    if (_restoring) { reply(nil, @"工作台正在重新加载"); return; }
    if ([action isEqual:@"hide"]) {
        BrowserTab *shown = floating ? _floating : _current;
        if (!key) [self hide];
        else {
            if (floating && _tabs[key]) [_floatingStack removeObject:_tabs[key]];
            if ([shown.tabKey isEqual:key]) {
                [self detach:shown];
                if (floating) [self restoreFloatingTop];
            }
        }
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
    BOOL show = [action isEqual:@"show"];
    BOOL prepare = [action isEqual:@"prepare"];
    BOOL control = [action isEqual:@"control"];
    if (!parent || !port || (!prepare && !control && !_foreground())) { reply(nil, @"请先回到工作台"); return; }
    if (!show && !prepare && (!web || (!control && ![self presented:web]))) { reply(nil, @"请先打开标签"); return; }
    if (prepare && (![body[@"target"] isKindOfClass:NSDictionary.class] ||
                    ![body[@"target"][@"threadId"] isKindOfClass:NSString.class] ||
                    ![body[@"target"][@"turnId"] isKindOfClass:NSString.class])) {
        reply(nil, @"工作会话无效"); return;
    }
    if (control) {
        if ([body[@"release"] boolValue]) {
            web.target = nil;
            web.idle = NO;
        }
        if (body[@"idle"] != nil) web.idle = [body[@"idle"] boolValue];
        web.owner = body[@"owner"];
    } else if (show || prepare || [action isEqual:@"navigate"]) {
        NSURL *url = BrowserURL(body[@"url"], port);
        if (!url) { reply(nil, @"仅支持有效的 HTTP 或 HTTPS 网页地址"); return; }
        if (show || prepare) {
            NSRect frame = show ? WorkInspectorFrame(body, parent) : NSZeroRect;
            if (show && NSIsEmptyRect(frame)) { reply(nil, @"浏览器尺寸已变更"); return; }
            // T3's unattached fill viewport. A device preset or explicit size
            // takes precedence on both surfaces, including after docking.
            NSSize size = (floating || prepare) ? NSMakeSize(1280, 800) : frame.size;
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
                configuration.preferences.inactiveSchedulingPolicy = _automation && [body[@"owner"] isEqual:@"agent"] ?
                    WKInactiveSchedulingPolicyNone : WKInactiveSchedulingPolicySuspend;
                if (_rules) [configuration.userContentController addContentRuleList:_rules];
                AgentPointer *pointer = nil;
                if (_automation) {
                    pointer = [[AgentPointer alloc] initWithFrame:frame];
                    [configuration.userContentController addScriptMessageHandlerWithReply:pointer
                        contentWorld:WKContentWorld.defaultClientWorld name:@"agentPointer"];
                }
                web = [[BrowserTab alloc] initWithFrame:(NSRect){NSZeroPoint, size} configuration:configuration];
                web.pointer = pointer;
                web.tabKey = key;
                web.navigationDelegate = self;
                web.UIDelegate = self;
                __weak typeof(self) weakSelf = self;
                __weak BrowserTab *weakWeb = web;
                web.onInteract = ^{
                    WorkBrowser *strong = weakSelf;
                    BrowserTab *target = weakWeb;
                    if (!strong || !target || strong->_current != target || !strong->_parent) return;
                    NSDictionary *payload = @{@"tab":target.tabKey, @"focused":@YES};
                    [strong->_parent callAsyncJavaScript:@"window.workBrowserChanged?.(state)" arguments:@{@"state":payload}
                        inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
                };
                _tabs[key] = web;
                [self observe:web enabled:YES];
            }
            if (prepare) web.target = body[@"target"];
            web.idle = NO;
            web.owner = _automation ? body[@"owner"] : @"unclaimed";
            if (show) {
                if (floating) {
                    web.floatingCanvas = frame;
                    web.floatingSource = size;
                }
                [self present:web floating:floating];
                if (floating) {
                    [web.player setHuman:[web.owner isEqual:@"human"]];
                    [web.player layoutInCanvas:frame source:size];
                } else [web place:frame source:size];
            } else if (![self presented:web]) {
                // Preparing an offscreen document never replaces either surface.
                web.frame = (NSRect){NSZeroPoint, size};
            }
            NSString *scheme = body[@"colorScheme"];
            web.appearance = [scheme isEqual:@"dark"] ? [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua] :
                [scheme isEqual:@"light"] ? [NSAppearance appearanceNamed:NSAppearanceNameAqua] : nil;
            if (created || (prepare && [body[@"navigate"] boolValue])) [self navigate:web url:url];
        } else [self navigate:web url:url];
    } else if (![self applyNavigation:action toTab:web]) { reply(nil, @"未知的浏览器操作"); return; }
    reply(@YES, nil);
}

- (BOOL)applyNavigation:(NSString *)action toTab:(BrowserTab *)web {
    if ([action isEqual:@"reload"]) {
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
    } else return NO;
    return YES;
}

- (void)cancelAutomation:(NSString *)identifier {
    if (![identifier isKindOfClass:NSString.class]) return;
    [_inflight removeObject:identifier];
}

// Resolve the target via the trusted panel, then dispatch only to that tab's
// separate WebKit instance. No website receives a reference to the host.
- (void)automate:(NSDictionary *)request reply:(void (^)(NSDictionary *))reply {
    NSString *requestId = [request[@"id"] isKindOfClass:NSString.class] ? request[@"id"] : nil;
    if (requestId) [_inflight addObject:requestId];
    __weak WorkBrowser *weakSelf = self;
    void (^respond)(NSDictionary *) = ^(NSDictionary *result) {
        WorkBrowser *browser = weakSelf;
        if (requestId) {
            if (!browser || ![browser->_inflight containsObject:requestId]) return;
            [browser->_inflight removeObject:requestId];
        }
        reply(result);
    };
    NSDictionary *command = request[@"command"];
    NSString *op = command[@"operation"];
    if (!_automation || !_parent || ![op isKindOfClass:NSString.class]) {
        respond(@{@"error":@"Browser automation unavailable."});
        return;
    }
    if (_restoring) {
        // No command has been dispatched. The broker can wait for a fresh
        // work snapshot under the original deadline without repeating a click.
        respond(@{@"pending":@YES, @"retry":@YES});
        return;
    }
    if (([op isEqual:@"navigate"] || ([op isEqual:@"open"] && command[@"url"])) &&
        !BrowserURL(command[@"url"], PetHostProcess.shared.currentPort)) {
        respond(@{@"error":@"Invalid browser URL."});
        return;
    }
    [_parent callAsyncJavaScript:@"return await window.workBrowserTarget(request, foreground)"
        arguments:@{@"request":request, @"foreground":@(_foreground())}
        inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:^(id value, NSError *err) {
        if (requestId && ![self->_inflight containsObject:requestId]) return;
        if (err || ![value isKindOfClass:NSDictionary.class]) {
            respond(@{@"error":@"Browser target unavailable."});
            return;
        }
        NSMutableDictionary *state = [value mutableCopy];
        if (state[@"error"] || [state[@"pending"] boolValue] || [state[@"closed"] boolValue]) {
            respond(state);
            return;
        }
        NSString *key = [state[@"slot"] isKindOfClass:NSString.class] ? state[@"slot"] : state[@"tabId"];
        BrowserTab *web = [key isKindOfClass:NSString.class] ? self->_tabs[key] : nil;
        if (web) {
            // A close, cancellation or takeover can race the asynchronous
            // target lookup. Never reassign a revoked tab from an old reply.
            if (![op isEqual:@"status"]) {
                if (![web.target[@"threadId"] isEqual:request[@"threadId"]] ||
                    ![web.target[@"turnId"] isEqual:request[@"turnId"]] ||
                    ([web.owner isEqual:@"human"] && ![state[@"control"][@"owner"] isEqual:@"human"])) {
                    respond(@{@"error":@"Browser control changed."});
                    return;
                }
                if ([op isEqual:@"handoff"]) web.owner = @"human";
            }
            state[@"viewport"] = @{@"width":@(round(NSWidth(web.bounds))),
                                  @"height":@(round(NSHeight(web.bounds)))};
        }
        if ([@[@"status", @"open", @"navigate", @"handoff"] containsObject:op]) {
            respond(state);
            return;
        }
        if (!web) {
            respond(@{@"error":@"Browser tab closed. Check status."});
            return;
        }
        if ([op isEqual:@"act"] && [@[@"back",@"forward",@"reload"] containsObject:command[@"action"]]) {
            [self applyNavigation:command[@"action"] toTab:web];
            respond(@{@"tabId":state[@"tabId"] ?: web.tabKey, @"done":@YES});
            return;
        }
        [self performOperation:command inTab:web state:state reply:respond];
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
    BOOL desktop = [command[@"operation"] isEqual:@"snapshot"] &&
        command[@"localControls"] == (__bridge id)kCFBooleanTrue &&
        command[@"localDesktop"] == (__bridge id)kCFBooleanTrue &&
        ![web.owner isEqual:@"human"] && !web.desktopProbe &&
        [state[@"viewportSetting"][@"mode"] isEqual:@"fill"] &&
        NSWidth(web.bounds) < 1280;
    NSRect savedFrame = web.frame;
    NSRect desktopFrame = NSMakeRect(savedFrame.origin.x, savedFrame.origin.y, 1280, 800);
    void (^restoreDesktop)(void) = ^{
        if (!desktop) return;
        web.desktopProbe = NO;
        if (self->_tabs[web.tabKey] == web && NSEqualRects(web.frame, desktopFrame)) {
            web.frame = savedFrame;
        }
    };
    void (^runEval)(void) = ^{
        if (desktop && (self->_tabs[web.tabKey] != web || [web.owner isEqual:@"human"])) {
            restoreDesktop();
            reply(@{@"error":@"Browser control changed."});
            return;
        }
        [web callAsyncJavaScript:source arguments:args inFrame:nil inContentWorld:world completionHandler:^(id answer, NSError *error) {
            restoreDesktop();
            if (upload && web.upload) {
                web.upload = nil;
                if (!error && ![answer[@"pending"] boolValue]) { reply(@{@"error":@"File picker did not open."}); return; }
            }
            if (self->_tabs[web.tabKey] != web) { reply(@{@"error":@"Browser tab changed."}); return; }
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
                if (error || !image || self->_tabs[web.tabKey] != web) { reply(@{@"error":@"Screenshot unavailable."}); return; }
                NSBitmapImageRep *bitmap = [NSBitmapImageRep imageRepWithData:image.TIFFRepresentation];
                NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
                if (!png.length || png.length > CHONKYFISH_WORK_MAX_IMAGE_BYTES) { reply(@{@"error":@"Screenshot too large."}); return; }
                state[@"png"] = [png base64EncodedStringWithOptions:0];
                state[@"imageWidth"] = @(bitmap.pixelsWide);
                state[@"imageHeight"] = @(bitmap.pixelsHigh);
                reply(state);
            }];
        }];
    };
    if (desktop) {
        web.desktopProbe = YES;
        web.frame = desktopFrame;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_MSEC), dispatch_get_main_queue(), runEval);
    } else {
        runEval();
    }
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action
        decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    NSURL *url = action.request.URL;
    BOOL safe = BrowserURL(url.absoluteString, PetHostProcess.shared.currentPort) != nil && !action.shouldPerformDownload;
    // Route a deliberate new-tab link into the same tab. Never create a popup.
    if (!action.targetFrame) {
        decide(WKNavigationActionPolicyCancel);
        if (safe && action.navigationType == WKNavigationTypeLinkActivated &&
            [action.request.HTTPMethod isEqual:@"GET"] &&
            (([self presented:web] && _foreground()) || [((BrowserTab *)web).owner isEqual:@"agent"]))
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
    completion(_tabs[tab.tabKey] == tab && [tab.owner isEqual:@"agent"] && frame.isMainFrame &&
        (parameters.allowsMultipleSelection || files.count == 1) ? files : nil);
}

- (void)webView:(WKWebView *)web requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)origin
        initiatedByFrame:(WKFrameInfo *)frame type:(WKMediaCaptureType)type
        decisionHandler:(void (^)(WKPermissionDecision))decide {
    decide(WKPermissionDecisionDeny);
}
@end
