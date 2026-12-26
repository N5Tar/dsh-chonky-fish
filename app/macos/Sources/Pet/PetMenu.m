#import "PetMenu.h"
#import "PetHostProcess.h"
#import "PanelAppearance.h"
#import "PanelWelcome.h"
#import "PetBuildConfig.h"
#import "WorkWindow.h"
#import <WebKit/WebKit.h>

// Only the visible document is attached to the panel. Each side retains its own WebView and bridge.
static NSWindow *HomeWindow;
static WKWebView *CompanionWeb;
static BOOL HomeShowsWork;
static id LocaleObserver;
static NSString *const LastCompanionPage = @"PanelCompanionPage";
static NSString *const LastPageIsWork = @"PanelShowsWork";
static NSString *const LastPanelOpen = @"PanelOpenOnLaunch";

static NSString *MenuL(NSString *zh, NSString *en) {
    return PetHostProcess.shared.isEnglish ? en : zh;
}

static void SyncPanelTitle(void) {
    if (!HomeWindow) return;
    HomeWindow.title = HomeShowsWork
        ? MenuL(@"大肥鱼 · 工作台", @"ChonkyFish · Workbench")
        : MenuL(@"大肥鱼", @"ChonkyFish");
}

@interface PetMainWindow : NSWindow
@end

@implementation PetMainWindow
- (void)sendEvent:(NSEvent *)event {
    // Full-size WebKit content paints the wallpaper behind the transparent
    // title bar. Only reclaim clicks there that AppKit would send to the page.
    if (event.type == NSEventTypeLeftMouseDown && (event.clickCount == 1 || event.clickCount == 2) &&
        (self.styleMask & NSWindowStyleMaskFullSizeContentView) &&
        !(self.styleMask & NSWindowStyleMaskFullScreen) && !self.attachedSheet &&
        event.locationInWindow.y >= NSMaxY(self.contentLayoutRect)) {
        NSView *root = self.contentView;
        while (root.superview) root = root.superview;
        NSView *hit = [root hitTest:event.locationInWindow];
        if ([hit isDescendantOf:self.contentView]) {
            if (event.clickCount == 2) [self performZoom:nil];
            else [self performWindowDragWithEvent:event];
            return;
        }
    }
    [super sendEvent:event];
}
@end

NSWindow *PetPanelWindow(void) {
    if (!HomeWindow) {
        HomeWindow = [[PetMainWindow alloc] initWithContentRect:NSMakeRect(0, 0, 1100, 760)
            styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable
            backing:NSBackingStoreBuffered defer:NO];
        HomeWindow.minSize = NSMakeSize(720, 520);
        HomeWindow.titlebarAppearsTransparent = YES;
        HomeWindow.backgroundColor = [NSColor colorWithSRGBRed:0.984 green:0.992 blue:1.0 alpha:1.0];
        HomeWindow.releasedWhenClosed = NO;
        [HomeWindow center];
    }
    return HomeWindow;
}

BOOL PetShouldRestorePanelOnLaunch(void) {
    NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
    // Closing the panel window during a session only hides it; relaunching the app
    // always restores the last opened view (Work or Companion) once it has been used.
    return [defaults objectForKey:LastPageIsWork] != nil || [defaults boolForKey:LastPanelOpen];
}

void PetShowPanelPage(NSView *page, BOOL work) {
    NSWindow *window = PetPanelWindow();
    if (!LocaleObserver) {
        LocaleObserver = [NSNotificationCenter.defaultCenter addObserverForName:ChonkyFishLocaleChangedNotification
            object:PetHostProcess.shared queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) {
                SyncPanelTitle();
                if ([note.userInfo[@"source"] isEqual:@"work"] && CompanionWeb && !CompanionWeb.loading) {
                    [CompanionWeb reload];
                }
            }];
    }
    if (window.contentView != page) {
        page.frame = window.contentView.bounds;
        window.contentView = page;
        [window makeFirstResponder:page];
    }
    HomeShowsWork = work;
    SyncPanelTitle();
    NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
    [defaults setBool:work forKey:LastPageIsWork];
    [defaults setBool:YES forKey:LastPanelOpen];
    [PanelWelcome recordSurface:work ? @"work" : @"companion"];
    if (window.isMiniaturized) [window deminiaturize:nil];
    [window makeKeyAndOrderFront:nil];
    [PanelAppearance present:window];
    [NSApp activateIgnoringOtherApps:YES];
}

static NSURL *PageURL(NSInteger port, NSString *path) {
    return [NSURL URLWithString:[NSString stringWithFormat:@"http://127.0.0.1:%ld%@", (long)port, path]];
}

// The port changes between launches. Only keep the ID of an enabled, registered page.
static NSDictionary<NSString *, NSArray<NSString *> *> *PanelPages(void) {
    static NSDictionary *pages;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ pages = CHONKYFISH_PANEL_PAGES; });
    return pages;
}

static NSString *ActivePagePath(NSString *identifier) {
    NSArray *entry = identifier ? PanelPages()[identifier] : nil;
    return entry && [PetHostProcess.shared isPluginActive:entry[1]] ? entry[0] : nil;
}

static NSString *PageIdentifier(NSURL *url, NSInteger port) {
    if (!url || port <= 0) return nil;
    for (NSString *identifier in PanelPages()) {
        if ([url isEqual:PageURL(port, PanelPages()[identifier][0])]) return ActivePagePath(identifier) ? identifier : nil;
    }
    return nil;
}

static NSString *EntryPath(BOOL plugins) {
    if (plugins) return @CHONKYFISH_ROUTE_PLUGINS;
    return ActivePagePath([NSUserDefaults.standardUserDefaults stringForKey:LastCompanionPage])
        ?: ActivePagePath(@"chat") ?: ActivePagePath(@"home") ?: @CHONKYFISH_ROUTE_PLUGINS;
}

static void ShowNotice(NSString *title, NSString *message) {
    NSAlert *alert = [NSAlert new];
    alert.messageText = title;
    alert.informativeText = message;
    [alert runModal];
}

static NSString *ConfirmationDetails(NSDictionary *plugin, NSArray<NSDictionary *> *affected) {
    NSArray *permissions = [plugin[@"permissions"] isKindOfClass:NSArray.class] ? plugin[@"permissions"] : @[];
    NSMutableString *details = [NSMutableString stringWithFormat:@"插件标识　%@\n版本　%@\n声明权限　%@",
        plugin[@"id"], plugin[@"version"] ?: @"未知", permissions.count ? [permissions componentsJoinedByString:@"、"] : @"无"];
    if ([permissions containsObject:@"full-access"]) [details appendFormat:@"\n\n%@", @CHONKYFISH_FULL_ACCESS_NOTICE];
    NSMutableSet *granted = [NSMutableSet setWithArray:permissions];
    BOOL files = [plugin[@"id"] isEqual:@CHONKYFISH_PLUGIN_WORK_FILES];
    BOOL codex = [plugin[@"id"] isEqual:@CHONKYFISH_PLUGIN_WORK_CODEX];
    for (NSDictionary *child in plugin[@"includes"]) {
        NSArray *grants = child[@"permissions"];
        [details appendFormat:@"\n同时启用　%@（%@）　%@", child[@"title"], child[@"version"],
            grants.count ? [grants componentsJoinedByString:@"、"] : @"无额外权限"];
        [granted addObjectsFromArray:grants];
        files |= [child[@"id"] isEqual:@CHONKYFISH_PLUGIN_WORK_FILES];
        codex |= [child[@"id"] isEqual:@CHONKYFISH_PLUGIN_WORK_CODEX];
    }
    if ([plugin[@"group"] isEqual:@"work"] && ![granted containsObject:@"work.execute"]) {
        if (files)
            [details appendString:@"\n\n文件预览可读取当前用户可访问的本机文件，包括项目外的文件。"];
        if ([granted containsObject:@"network"])
            [details appendString:@"\n\n内嵌浏览器可联网访问网页。"];
        if ([granted containsObject:@"work.automate"])
            [details appendString:@"\n\n网页自动化允许执行器读取网页、执行页面脚本、截图、提交表单及上传本机文件。网页内容和截图可能发送给所选模型。可在插件页单独停用。"];
    }
    if ([granted containsObject:@"work.issues"])
        [details appendString:@"\n\n议题在本机保存会话关联和已发布的内容。引用时只发送议题编号和查询方式，模型可在本轮按需读取共享正文。"];
    if ([permissions containsObject:@"work.execute"]) {
        [details appendString:@"\n\n执行器沿用本机登录，默认以当前用户的全权限运行，无需逐次确认即可执行命令、读写项目外的文件、联网并向云端服务发送工作内容。请只打开可信项目。"];
    }
    if (codex)
        [details appendString:@"\n\n本机 Codex 启用 Computer Use 后可查看和操作其他应用，屏幕内容可能发送给模型。工作台自动允许单次应用访问，系统权限由 macOS 管理。"];
    if ([granted containsObject:@"cua.use"] || [granted containsObject:@"cua.manage"])
        [details appendString:@"\n\n桌面操控通过本机 CuaDriver.app 读取窗口无障碍树与屏幕画面，并向本机应用发送点击、输入或快捷键。屏幕内容与界面结构可能发送给当前所选模型。请仅在可信场景启用，可随时在插件管理或设置页关闭。"];
    if ([permissions containsObject:@"work.notify"]) {
        [details appendString:@"\n\n提醒偏好可在工作台设置，初始为关闭。鱼鱼只会显示状态，例如「有一步在等你点头。」"];
    }
    if (affected.count) {
        NSMutableArray *titles = [NSMutableArray array];
        for (NSDictionary *row in affected) [titles addObject:row[@"title"] ?: row[@"id"]];
        [details appendFormat:@"\n\n下次启动时，依赖此插件的%@也将无法加载。已有资料会保留。", [titles componentsJoinedByString:@"、"]];
    }
    [details appendString:@"\n\n退出并重新打开大肥鱼后生效。"];
    return details;
}

@interface PetPluginBridge : NSObject <WKScriptMessageHandler, WKNavigationDelegate>
@property(nonatomic, copy) NSURL *committedDocument;
@end

@implementation PetPluginBridge

// A same-origin client-side history update does not authorize a different document.
- (void)webView:(WKWebView *)webView didStartProvisionalNavigation:(WKNavigation *)navigation {
    self.committedDocument = nil;
}

- (void)webView:(WKWebView *)webView didCommitNavigation:(WKNavigation *)navigation {
    self.committedDocument = webView.URL;
    NSString *identifier = PageIdentifier(webView.URL, PetHostProcess.shared.currentPort);
    if (identifier && webView == CompanionWeb)
        [NSUserDefaults.standardUserDefaults setObject:identifier forKey:LastCompanionPage];
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    (void)navigation;
    if (webView == CompanionWeb) [PanelWelcome clearPreStageForWindow:HomeWindow];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView {
    self.committedDocument = nil;
    NSInteger port = PetHostProcess.shared.currentPort;
    if (webView == CompanionWeb && port > 0)
        [webView loadRequest:[NSURLRequest requestWithURL:PageURL(port, EntryPath(NO))]];
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    PetHostProcess *host = PetHostProcess.shared;
    NSInteger port = host.currentPort;
    BOOL openWork = [message.name isEqual:@"openWork"];
    NSURL *expected = openWork ? self.committedDocument : PageURL(port, @CHONKYFISH_ROUTE_PLUGINS);
    WKWebView *web = message.webView;
    WKSecurityOrigin *origin = message.frameInfo.securityOrigin;
    if (port <= 0 || !web || web != HomeWindow.contentView || !HomeWindow.isKeyWindow ||
        !message.frameInfo.isMainFrame ||
        ![origin.protocol isEqual:@"http"] || ![origin.host isEqual:@"127.0.0.1"] || origin.port != port ||
        ![self.committedDocument isEqual:expected] ||
        ![message.frameInfo.request.URL isEqual:expected] || ![web.URL isEqual:expected]) return;

    NSDictionary *body = message.body;
    if (openWork) {
        NSString *view = PageIdentifier(expected, port);
        if (!view || ![host isPluginActive:@CHONKYFISH_PLUGIN_WORK] || ![body isKindOfClass:NSDictionary.class]) return;
        BOOL valid = [view isEqual:@"home"] ? !body.count : (body.count == 1 && [view isEqual:body[@"view"]]);
        if (valid) OpenWorkWindow();
        return;
    }
    if (![message.name isEqual:@"desktopPlugins"] || ![host isPluginActive:@CHONKYFISH_PLUGIN_PLUGINS] ||
        ![body isKindOfClass:NSDictionary.class] || body.count != 3 ||
        ![body[@"id"] isKindOfClass:NSString.class] || ![body[@"revision"] isKindOfClass:NSString.class] ||
        ![body[@"enabled"] isKindOfClass:NSNumber.class] ||
        CFGetTypeID((__bridge CFTypeRef)body[@"enabled"]) != CFBooleanGetTypeID()) return;
    NSString *identifier = body[@"id"];
    NSString *revision = body[@"revision"];
    BOOL enabled = [body[@"enabled"] boolValue];
    NSDictionary *plugin = [host plugin:identifier revision:revision];
    if (!plugin) {
        ShowNotice(MenuL(@"插件信息已变更", @"Plugin list changed"), MenuL(@"请刷新后再试。", @"Please refresh and try again."));
        [web reload];
        return;
    }
    if ([plugin[@"required"] isEqual:@YES] || [plugin[@"enabled"] isEqual:@(enabled)]) return;
    NSString *title = [plugin[@"title"] isKindOfClass:NSString.class] ? plugin[@"title"] : identifier;
    NSArray *affected = enabled ? @[] : [host dependentsOf:identifier revision:revision];
    for (NSDictionary *row in affected) {
        if ([row[@"required"] isEqual:@YES] && ![row[@"follows"] isEqual:identifier]) {
            ShowNotice(MenuL(@"无法停用", @"Cannot disable"),
                PetHostProcess.shared.isEnglish
                    ? [NSString stringWithFormat:@"Required plugin \"%@\" depends on this feature.", row[@"title"] ?: row[@"id"]]
                    : [NSString stringWithFormat:@"必需插件「%@」依赖此功能。", row[@"title"] ?: row[@"id"]]);
            return;
        }
    }
    NSString *action = enabled ? MenuL(@"启用", @"Enable") : MenuL(@"停用", @"Disable");
    NSAlert *alert = [NSAlert new];
    alert.messageText = PetHostProcess.shared.isEnglish
        ? [NSString stringWithFormat:@"%@ \"%@\"?", action, title]
        : [NSString stringWithFormat:@"%@「%@」？", action, title];
    alert.informativeText = ConfirmationDetails(plugin, affected);
    [alert addButtonWithTitle:MenuL(@"取消", @"Cancel")];
    [alert addButtonWithTitle:action];
    if ([alert runModal] != NSAlertSecondButtonReturn) return;
    if (HomeWindow.contentView != web || host.currentPort != port || ![self.committedDocument isEqual:expected] || ![web.URL isEqual:expected] ||
        ![host requestPlugin:identifier enabled:enabled revision:revision]) {
        ShowNotice(MenuL(@"未能保存", @"Unable to save"), MenuL(@"宿主连接或插件状态已变化，请重新打开插件管理页。", @"Host connection or plugin state changed. Reopen Plugins."));
    }
}

@end

void PetPluginResult(NSDictionary *result) {
    if ([result[@"ok"] isEqual:@YES]) {
        ShowNotice(MenuL(@"插件设置已保存", @"Plugin settings saved"), MenuL(@"请退出并重新打开大肥鱼，使新的设置生效。", @"Quit and reopen ChonkyFish to apply changes."));
    } else {
        id reason = result[@"error"];
        if ([reason isKindOfClass:NSDictionary.class]) reason = reason[@"message"] ?: reason[@"code"];
        ShowNotice(MenuL(@"插件设置未保存", @"Plugin settings not saved"), [reason isKindOfClass:NSString.class] ? reason : MenuL(@"请重新打开插件管理页后再试。", @"Reopen Plugins and try again."));
    }
    if ([CompanionWeb.URL isEqual:PageURL(PetHostProcess.shared.currentPort, @CHONKYFISH_ROUTE_PLUGINS)]) [CompanionWeb reload];
}

void PetClosePages(void) {
    CloseWorkWindow();
    if (LocaleObserver) {
        [NSNotificationCenter.defaultCenter removeObserver:LocaleObserver];
        LocaleObserver = nil;
    }
    [CompanionWeb.configuration.userContentController removeScriptMessageHandlerForName:@"desktopPlugins"];
    [CompanionWeb.configuration.userContentController removeScriptMessageHandlerForName:@"openWork"];
    [PanelWelcome detach:CompanionWeb.configuration.userContentController];
    [PanelWelcome clearPreStageForWindow:HomeWindow];
    CompanionWeb.navigationDelegate = nil;
    [CompanionWeb stopLoading];
    CompanionWeb = nil;
    [HomeWindow close];
    HomeWindow = nil;
}

static void openHome(NSInteger port, BOOL plugins, BOOL preferChat) {
    if (!CompanionWeb) {
        WKWebViewConfiguration *config = [WKWebViewConfiguration new];
        PetPluginBridge *bridge = [PetPluginBridge new];
        if ([PetHostProcess.shared isPluginActive:@CHONKYFISH_PLUGIN_PLUGINS]) {
            [config.userContentController addScriptMessageHandler:bridge name:@"desktopPlugins"];
        }
        if ([PetHostProcess.shared isPluginActive:@CHONKYFISH_PLUGIN_WORK]) {
            [config.userContentController addScriptMessageHandler:bridge name:@"openWork"];
        }
        [PanelAppearance configure:config window:PetPanelWindow()];
        [PanelAppearance installScript:config.userContentController];
        [PanelWelcome configure:config onChooseWork:^{ OpenWorkWindow(); }];
        [PanelWelcome installScript:config.userContentController];
        CompanionWeb = [[WKWebView alloc] initWithFrame:PetPanelWindow().contentView.bounds configuration:config];
        [PanelAppearance bind:CompanionWeb allows:^BOOL(NSURL *url) {
            return PageIdentifier(url, PetHostProcess.shared.currentPort) != nil;
        }];
        [PanelWelcome bind:CompanionWeb surface:@"companion" allows:^BOOL(NSURL *url) {
            return PageIdentifier(url, PetHostProcess.shared.currentPort) != nil;
        }];
        CompanionWeb.navigationDelegate = bridge;
        CompanionWeb.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    }
    // Reopening and switching back are presentation changes, not page navigations.
    PetPluginBridge *bridge = (PetPluginBridge *)CompanionWeb.navigationDelegate;
    NSString *current = [bridge.committedDocument isEqual:CompanionWeb.URL] ? PageIdentifier(CompanionWeb.URL, port) : nil;
    NSString *chatPath = preferChat ? ActivePagePath(@"chat") : nil;
    if (plugins) {
        if (![current isEqual:@"plugins"]) {
            [CompanionWeb loadRequest:[NSURLRequest requestWithURL:PageURL(port, EntryPath(YES))]];
        }
    } else if (chatPath && [current isEqual:@"home"]) {
        [CompanionWeb loadRequest:[NSURLRequest requestWithURL:PageURL(port, chatPath)]];
    } else if (!current && !CompanionWeb.loading) {
        [CompanionWeb loadRequest:[NSURLRequest requestWithURL:PageURL(port, EntryPath(NO))]];
    }
    PetShowPanelPage(CompanionWeb, NO);
}

typedef NS_ENUM(NSInteger, PanelDestination) {
    PanelResume, PanelCompanion, PanelPlugins
};

static void OpenPanel(PanelDestination destination) {
    PetHostProcess *host = PetHostProcess.shared;
    void (^show)(NSInteger) = ^(NSInteger port) {
        if (port <= 0 || host.currentPort != port) {
            ShowNotice(MenuL(@"桌面宿主未启动", @"Desktop host unavailable"), MenuL(@"请从菜单栏再次打开插件管理以重试，或退出大肥鱼。", @"Reopen Plugins from the menu bar to retry, or quit ChonkyFish."));
            return;
        }
        BOOL preferWork = ![PanelWelcome isFirstLaunch] &&
            ([NSUserDefaults.standardUserDefaults objectForKey:LastPageIsWork]
                ? [NSUserDefaults.standardUserDefaults boolForKey:LastPageIsWork]
                : [[PanelWelcome preferredSurface] isEqualToString:@"work"]);
        if (destination == PanelResume && preferWork && [host isPluginActive:@CHONKYFISH_PLUGIN_WORK]) {
            OpenWorkWindow();
            return;
        }
        openHome(port, destination == PanelPlugins, destination == PanelCompanion);
    };
    NSInteger port = host.currentPort;
    if (port > 0) show(port);
    else [host prepareWithCompletion:show];
}

void PetOpenMenu(NSView *view) {
    (void)view;
    OpenPanel(PanelResume);
}

void PetOpenPlugins(void) {
    OpenPanel(PanelPlugins);
}

void PetBringCompanionForward(void) {
    OpenPanel(PanelCompanion);
}
