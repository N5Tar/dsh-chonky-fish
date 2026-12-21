#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

// Test doubles stay confined to this executable. WebKit, the pipe, the real host and the
// actual native factories run unchanged. No modal dialog or desktop pet is made visible.
static BOOL allowKey = YES, confirm = NO;
static int prompts = 0, notices = 0;
@interface SilentWindow : NSWindow
@property(nonatomic) NSUInteger frontRequests;
@end
@implementation SilentWindow
- (BOOL)isKeyWindow { return allowKey; }
- (void)makeKeyAndOrderFront:(id)sender { self.frontRequests++; }
@end

@interface TestAlert : NSAlert
@end
@implementation TestAlert
- (NSModalResponse)runModal {
    if (self.buttons.count == 2) {
        prompts++;
        return confirm ? NSAlertSecondButtonReturn : NSAlertFirstButtonReturn;
    }
    notices++;
    return NSAlertFirstButtonReturn;
}
@end

#define NSAlert TestAlert
#define NSWindow SilentWindow
#define NSApp ((NSApplication *)nil)
#import "PetMenu.m"
#undef NSApp
#undef NSWindow
#undef NSAlert

@interface SilentPanel : NSPanel
@end
@implementation SilentPanel
- (void)orderFrontRegardless {}
@end
id TestPanel(NSRect frame) {
    return [[SilentPanel alloc] initWithContentRect:frame styleMask:NSWindowStyleMaskBorderless
                                          backing:NSBackingStoreBuffered defer:NO];
}
#define PetPanelCreate TestPanel
#define main PetAppEntry
#import "PetApp.m"
#undef main
#undef PetPanelCreate

static BOOL waitUntil(BOOL (^check)(void), double seconds) {
    NSDate *until = [NSDate dateWithTimeIntervalSinceNow:seconds];
    while (!check() && until.timeIntervalSinceNow > 0)
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.025]];
    return check();
}
static id script(WKWebView *view, NSString *js) {
    __block BOOL done = NO;
    __block id value;
    [view evaluateJavaScript:js completionHandler:^(id output, NSError *error) {
        if (error) NSLog(@"JS error %@", error);
        value = output; done = YES;
    }];
    assert(waitUntil(^BOOL {return done;}, 5));
    return value;
}
static int runTest(PetHostProcess *host, BOOL restart) {
#define REQUIRE(expr) do { if (!(expr)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #expr); return 1; } } while(0)
    NSInteger port = [host ensureRunningPort];
    REQUIRE(port);
    REQUIRE([host isPluginActive:@CHONKYFISH_PLUGIN_PLUGINS]);
    REQUIRE(![host isPluginActive:@CHONKYFISH_PLUGIN_PREFERENCES]);
    REQUIRE(!PetPowerGuard.shared.preventIdleSleep);
    REQUIRE(![host isPluginActive:@CHONKYFISH_PLUGIN_QUICK_CHAT]);
    REQUIRE(![host isPluginActive:@CHONKYFISH_PLUGIN_HOME]);
    REQUIRE([host isPluginActive:@CHONKYFISH_PLUGIN_AVATAR] == restart);

    PetApp *delegate = [PetApp new];
    [delegate onHostReady:nil];
    PetView *avatar = [delegate valueForKey:@"view"];
    REQUIRE((avatar != nil) == restart);
    REQUIRE(![delegate valueForKey:@"bubbleController"]);
    REQUIRE(![delegate valueForKey:@"preventSleepItem"]);
    if (restart) {
        REQUIRE(!avatar.onQuickChatTap);
        REQUIRE(avatar.subviews.count == 1);
        REQUIRE(![avatar valueForKey:@"chatButton"]);
        // Dock reopen must restore the panel even if AppKit counts the avatar as visible.
        SilentWindow *panel = [[SilentWindow alloc] initWithContentRect:NSMakeRect(0,0,720,560)
            styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
        panel.releasedWhenClosed = NO;
        HomeWindow = panel;
        [NSUserDefaults.standardUserDefaults setBool:NO forKey:LastPageIsWork];
        REQUIRE(![delegate applicationShouldHandleReopen:NSApp hasVisibleWindows:YES]);
        REQUIRE(panel.frontRequests == 1 && CompanionWeb && panel.contentView == CompanionWeb);
        WKWebView *original = CompanionWeb;
        REQUIRE(![delegate applicationShouldHandleReopen:NSApp hasVisibleWindows:NO]);
        REQUIRE(panel.frontRequests == 2 && HomeWindow == panel && panel.contentView == original);
        [delegate unloadContributions];
        REQUIRE(![avatar valueForKey:@"pointer"]);
        REQUIRE(![avatar valueForKey:@"playback"]);
        // Quitting with the panel open must auto-restore it on next launch.
        REQUIRE(PetShouldRestorePanelOnLaunch());
        [delegate onHostReady:nil];
        REQUIRE(HomeWindow && CompanionWeb && HomeWindow.contentView == CompanionWeb &&
            ((SilentWindow *)HomeWindow).frontRequests == 1);
        // Closing the panel window manually before quit must still restore the last opened panel on relaunch.
        [HomeWindow close];
        REQUIRE(PetShouldRestorePanelOnLaunch());
        [delegate unloadContributions];
        [delegate onHostReady:nil];
        REQUIRE(HomeWindow && CompanionWeb && HomeWindow.contentView == CompanionWeb);
        // Legacy fallback: even if an older build wrote PanelOpenOnLaunch=NO, existing PanelShowsWork still restores.
        [NSUserDefaults.standardUserDefaults setBool:NO forKey:LastPanelOpen];
        REQUIRE(PetShouldRestorePanelOnLaunch());
        [delegate unloadContributions];
        NSLog(@"PASS real restart activates only requested avatar, no chat or sleep; timers released.");
        return 0;
    }
    REQUIRE([EntryPath(NO) isEqual:@CHONKYFISH_ROUTE_PLUGINS]);
    HomeWindow = [[SilentWindow alloc] initWithContentRect:NSMakeRect(0,0,720,560)
        styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
    HomeWindow.releasedWhenClosed = NO;
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    PetPluginBridge *bridge = [PetPluginBridge new];
    [config.userContentController addScriptMessageHandler:bridge name:@"desktopPlugins"];
    WKWebView *web = [[WKWebView alloc] initWithFrame:HomeWindow.contentView.bounds configuration:config];
    web.navigationDelegate = bridge;
    CompanionWeb = web;
    HomeWindow.contentView = web;
    NSString *path = @CHONKYFISH_ROUTE_PLUGINS;
    NSString *click = @"document.querySelector('[data-plugin=\"pet.avatar\"]').click(); true";
    [web loadRequest:[NSURLRequest requestWithURL:PageURL(port,[path stringByAppendingString:@"?other"]) ]];
    REQUIRE(waitUntil(^BOOL {return !web.loading && web.URL != nil;},10));
    REQUIRE([script(web,click) boolValue]);
    waitUntil(^BOOL{return prompts + notices > 0;}, .35);
    REQUIRE(!prompts && !notices);
    [web loadRequest:[NSURLRequest requestWithURL:PageURL(port,path)]];
    REQUIRE(waitUntil(^BOOL {return !web.loading && [web.URL isEqual:PageURL(port,path)];},10));
    REQUIRE([script(web,@"document.querySelector('#plugin-bridge-note').hidden") boolValue]);
    NSLog(@"Window metrics at 720px %@", script(web,@"[document.documentElement.clientWidth,document.documentElement.scrollWidth,document.querySelectorAll('.plugin-row').length]"));
    REQUIRE([script(web,@"document.documentElement.scrollWidth===document.documentElement.clientWidth") boolValue]);
    REQUIRE([script(web,@"window.i=document.createElement('iframe');i.src=location.href;document.body.appendChild(i);true") boolValue]);
    REQUIRE(waitUntil(^BOOL{return [script(web,@"!!window.i.contentDocument?.querySelector('button[data-plugin]')") boolValue];},5));
    REQUIRE([script(web,[@"window.i.contentDocument" stringByAppendingString:[click substringFromIndex:@"document".length]]) boolValue]);
    waitUntil(^BOOL{return prompts + notices > 0;},.35);
    REQUIRE(!prompts && !notices);
    REQUIRE([script(web,@"window.i.remove();true") boolValue]);
    allowKey = NO;
    REQUIRE([script(web,click) boolValue]);
    waitUntil(^BOOL{return prompts + notices > 0;},.35);
    REQUIRE(!prompts && !notices);
    allowKey = YES;
    REQUIRE([script(web,click) boolValue]);
    REQUIRE(waitUntil(^BOOL{return prompts==1;},2));
    REQUIRE([host plugin:@"pet.avatar" revision:@"fresh"]);
    NSLog(@"PASS wrong URL, iframe, inactive window rejected; native cancellation leaves revision unchanged.");
    confirm = YES;
    __block NSDictionary *result;
    id token = [NSNotificationCenter.defaultCenter addObserverForName:ChonkyFishPluginResultNotification object:host
        queue:nil usingBlock:^(NSNotification *n) { result = n.userInfo; PetPluginResult(result); }];
    REQUIRE([script(web,click) boolValue]);
    REQUIRE(waitUntil(^BOOL{return result != nil;},3));
    REQUIRE([result[@"ok"] isEqual:@YES]);
    REQUIRE(prompts==2 && notices==1);
    REQUIRE(![host isPluginActive:@"pet.avatar"]);
    REQUIRE(![host plugin:@"pet.avatar" revision:@"fresh"]);
    REQUIRE(waitUntil(^BOOL {return !web.loading;},10));
    REQUIRE([script(web,@"document.querySelector('[data-plugin=\"pet.avatar\"]').closest('.plugin-row').dataset.pending==='true'") boolValue]);
    [NSNotificationCenter.defaultCenter removeObserver:token];
    [delegate unloadContributions];
    NSLog(@"PASS main-frame confirmation, real host save, pending restart, refreshed web view.");
    return 0;
}
static int verifyQuick(PetHostProcess *host, BOOL readOnly) {
    REQUIRE([host ensureRunningPort]);
    REQUIRE(host.isCompanionReadOnly == readOnly);
    REQUIRE([host isPluginActive:@CHONKYFISH_PLUGIN_QUICK_CHAT]);
    REQUIRE([host isPluginActive:@CHONKYFISH_PLUGIN_PREFERENCES]);
    REQUIRE([host isPluginActive:@CHONKYFISH_PLUGIN_HOME] == readOnly);
    [NSUserDefaults.standardUserDefaults setObject:@"not-a-registered-view" forKey:LastCompanionPage];
    REQUIRE([EntryPath(NO) isEqual:readOnly ? @CHONKYFISH_ROUTE_PAGE : @CHONKYFISH_ROUTE_CHAT_PAGE]);
    REQUIRE([EntryPath(YES) isEqual:@CHONKYFISH_ROUTE_PLUGINS]);
    NSString *revision = [host valueForKey:@"catalog"][@"revision"];
    NSDictionary *tools = [host plugin:@"companion.tools" revision:revision];
    NSString *notice = ConfirmationDetails(tools, @[]);
    REQUIRE([notice containsString:tools[@"version"]]);
    REQUIRE([notice containsString:@"没有沙箱"] && [notice containsString:@"执行命令"]);
    REQUIRE([ConfirmationDetails([host plugin:@CHONKYFISH_PLUGIN_WORK_NOTICE revision:revision], @[]) containsString:@"有一步在等你点头"]);
    NSString *workDetails = ConfirmationDetails([host plugin:@CHONKYFISH_PLUGIN_WORK_CODEX revision:revision], @[]);
    REQUIRE([workDetails containsString:@"云端服务"] && [workDetails containsString:@"全权限"] && [workDetails containsString:@"项目外"]);
    NSDictionary *chat = [host plugin:@CHONKYFISH_PLUGIN_QUICK_CHAT revision:revision];
    NSDictionary *avatarPlugin = [host plugin:@CHONKYFISH_PLUGIN_AVATAR revision:revision];
    NSArray *dependents = [host dependentsOf:avatarPlugin[@"id"] revision:revision];
    REQUIRE([ConfirmationDetails(avatarPlugin, dependents) containsString:chat[@"title"]]);
    REQUIRE([[host dependentsOf:@"companion.persona" revision:revision] containsObject:chat]);
    REQUIRE([host isPluginActive:@CHONKYFISH_PLUGIN_AVATAR]);
    PetApp *delegate = [PetApp new];
    [delegate onHostReady:nil];
    PetView *avatar = [delegate valueForKey:@"view"];
    PetBubbleController *bubble = [delegate valueForKey:@"bubbleController"];
    id client = [bubble valueForKey:@"chatClient"];
    REQUIRE(bubble && client && avatar.onQuickChatTap);
    REQUIRE([avatar valueForKey:@"chatButton"]);
    REQUIRE([delegate valueForKey:@"preventSleepItem"]);
    REQUIRE(waitUntil(^BOOL {return [[bubble valueForKey:@"initialized"] boolValue];},3));
    REQUIRE(!PetPowerGuard.shared.preventIdleSleep);
    REQUIRE([client valueForKey:@"streamTask"]);
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    WKWebView *web = [[WKWebView alloc] initWithFrame:NSMakeRect(0,0,720,560) configuration:config];
    NSURL *url = PageURL(host.currentPort,EntryPath(NO));
    [web loadRequest:[NSURLRequest requestWithURL:url]];
    REQUIRE(waitUntil(^BOOL {return !web.loading && [web.URL isEqual:url];},10));
    if (readOnly) {
        REQUIRE([script(web,@"document.querySelector('.cf-sidebar-foot')?.textContent.includes('只读')") boolValue]);
        // An empty POST cannot start a model even if the read-only guard regresses.
        NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:PageURL(host.currentPort, @CHONKYFISH_ROUTE_CHAT_SEND)];
        request.HTTPMethod = @"POST";
        __block NSInteger status = 0;
        [[NSURLSession.sharedSession dataTaskWithRequest:request completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
            dispatch_async(dispatch_get_main_queue(), ^{ status = ((NSHTTPURLResponse *)response).statusCode; });
        }] resume];
        REQUIRE(waitUntil(^BOOL {return status == 409;}, 3));
    } else {
        REQUIRE([script(web,@"location.search==='?view=chat' && !!document.getElementById('chat-input') && document.body.innerText.includes('悄悄话')") boolValue]);
    }
    [web stopLoading];
    NSLog(@"PASS avatar, quick chat button, SSE first snapshot, retained preference, %@", readOnly ? @"shared read-only" : @"chat entry without home");
    [delegate unloadContributions];
    REQUIRE(![avatar valueForKey:@"chatButton"]);
    REQUIRE(![client valueForKey:@"streamTask"]);
    REQUIRE(![client valueForKey:@"reconnectTimer"]);
    REQUIRE(![delegate valueForKey:@"bubbleController"]);
    REQUIRE(![avatar valueForKey:@"pointer"]);
    REQUIRE(![avatar valueForKey:@"playback"]);
    NSLog(@"PASS unload cancels stream + reconnect and removes button + timers.");
    return 0;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        [NSApplication.sharedApplication setActivationPolicy:NSApplicationActivationPolicyProhibited];
        PetHostProcess *host = PetHostProcess.shared;
        NSString *mode = [NSString stringWithUTF8String:argv[1]];
        int rc = ([mode isEqual:@"chat"] || [mode isEqual:@"readOnly"])
            ? verifyQuick(host,[mode isEqual:@"readOnly"]) : runTest(host,[mode isEqual:@"restart"]);
        [host shutdown];
        return rc;
    }
}
