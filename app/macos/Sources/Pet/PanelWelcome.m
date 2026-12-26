#import "PanelWelcome.h"
#import "PetBuildConfig.h"
#import "PetHostProcess.h"
#import <QuartzCore/QuartzCore.h>
#import <fcntl.h>
#import <sys/stat.h>
#import <unistd.h>

typedef void (^WelcomeReply)(id _Nullable, NSString * _Nullable);
typedef BOOL (^WelcomePageCheck)(NSURL * _Nullable);
static NSString *const WelcomeChannel = @"fishWelcome";

static WKContentWorld *WelcomeWorld(void) { return [WKContentWorld worldWithName:WelcomeChannel]; }
static NSFileManager *WelcomeFiles(void) { return NSFileManager.defaultManager; }
static NSString *WelcomeAssets(void) {
    return [NSBundle.mainBundle.resourcePath stringByAppendingPathComponent:@CHONKYFISH_WELCOME_RESOURCES];
}
static NSString *WelcomeHome(void) {
    NSString *home = NSProcessInfo.processInfo.environment[@"HOME"] ?: NSHomeDirectory();
    return [home stringByAppendingPathComponent:@CHONKYFISH_WELCOME_DIR];
}
static NSString *WelcomeStateFile(void) {
    return [WelcomeHome() stringByAppendingPathComponent:@CHONKYFISH_WELCOME_STATE];
}

static NSDictionary *ReadWelcomeState(NSString *path, NSUInteger limit) {
    if (!path.length) return nil;
    int fd = open(path.fileSystemRepresentation, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK);
    if (fd < 0) return nil;
    struct stat st;
    NSData *result = nil;
    if (!fstat(fd, &st) && S_ISREG(st.st_mode) && st.st_size > 0 && (NSUInteger)st.st_size <= limit) {
        NSFileHandle *handle = [[NSFileHandle alloc] initWithFileDescriptor:fd closeOnDealloc:NO];
        result = [handle readDataUpToLength:(NSUInteger)st.st_size + 1 error:nil];
        if (result.length != (NSUInteger)st.st_size) result = nil;
    }
    close(fd);
    id json = result ? [NSJSONSerialization JSONObjectWithData:result options:0 error:nil] : nil;
    return [json isKindOfClass:NSDictionary.class] ? json : nil;
}

@interface PanelWelcomePreStageView : NSView
@end

@implementation PanelWelcomePreStageView
- (NSView *)hitTest:(NSPoint)point {
    (void)point;
    return nil;
}
- (void)drawRect:(NSRect)dirtyRect {
    (void)dirtyRect;
    NSGradient *bg = [[NSGradient alloc] initWithStartingColor:[NSColor colorWithSRGBRed:0.953 green:0.976 blue:1.0 alpha:1.0]
                                                   endingColor:[NSColor colorWithSRGBRed:0.918 green:0.953 blue:0.988 alpha:1.0]];
    [bg drawInRect:self.bounds angle:-90.0];
}
@end

@interface PanelWelcomeEntry : NSObject
@property(nonatomic, copy) NSString *surface;
@property(nonatomic, copy) WelcomePageCheck allows;
@end

@implementation PanelWelcomeEntry
@end

@interface PanelWelcome () <WKScriptMessageHandlerWithReply>
@property(nonatomic, strong) NSMapTable<WKWebView *, PanelWelcomeEntry *> *pages;
@property(nonatomic, copy, nullable) NSString *source;
@property(nonatomic, copy, nullable) NSString *pendingMode;
@property(nonatomic) BOOL completed;
@property(nonatomic, copy) NSString *lastSurface;
@property(nonatomic, copy, nullable) dispatch_block_t chooseWorkHandler;
@property(nonatomic, weak, nullable) NSView *preStageView;
@end

@implementation PanelWelcome

+ (PanelWelcome *)shared {
    static PanelWelcome *instance;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        instance = [PanelWelcome new];
        instance.pages = [NSMapTable weakToStrongObjectsMapTable];
        instance.lastSurface = @"companion";
        NSString *scriptPath = [WelcomeAssets() stringByAppendingPathComponent:@CHONKYFISH_WELCOME_SCRIPT];
        instance.source = [NSString stringWithContentsOfFile:scriptPath encoding:NSUTF8StringEncoding error:nil];
        [instance loadPersistedState];
        instance.pendingMode = instance.completed ? @"loading" : @"first";
    });
    return instance;
}

- (void)loadPersistedState {
    NSDictionary *saved = ReadWelcomeState(WelcomeStateFile(), CHONKYFISH_WELCOME_STATE_BYTES);
    if ([saved[@"schema"] isKindOfClass:NSNumber.class] && [saved[@"schema"] integerValue] == CHONKYFISH_WELCOME_SCHEMA) {
        self.completed = [saved[@"completed"] isEqual:@YES];
        NSString *surf = saved[@"surface"];
        if ([surf isKindOfClass:NSString.class] && ([@[@"companion", @"work"] containsObject:surf])) {
            self.lastSurface = surf;
        }
    }
}

- (void)savePersistedStateWithCompleted:(BOOL)completed surface:(NSString *)surface {
    NSDictionary *payload = @{
        @"schema": @(CHONKYFISH_WELCOME_SCHEMA),
        @"completed": @(completed),
        @"surface": surface ?: @"companion",
    };
    NSData *bytes = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
    if (!bytes.length || bytes.length > CHONKYFISH_WELCOME_STATE_BYTES) return;
    if (![WelcomeFiles() createDirectoryAtPath:WelcomeHome() withIntermediateDirectories:YES
                                    attributes:@{NSFilePosixPermissions: @0700} error:nil]) return;
    [bytes writeToFile:WelcomeStateFile() options:NSDataWritingAtomic error:nil];
}

+ (BOOL)isEnabled {
    if (NSApplication.sharedApplication.activationPolicy == NSApplicationActivationPolicyProhibited) return NO;
    return self.shared.source.length > 0;
}

+ (BOOL)isFirstLaunch {
    return [self isEnabled] && !self.shared.completed;
}

+ (BOOL)shouldOpenOnLaunch {
    return [self isFirstLaunch];
}

+ (NSString *)preferredSurface {
    return self.shared.lastSurface ?: @"companion";
}

+ (void)recordSurface:(NSString *)surface {
    if (![self isEnabled]) return;
    PanelWelcome *host = self.shared;
    if (!host.completed || !([@[@"companion", @"work"] containsObject:surface])) return;
    if ([host.lastSurface isEqualToString:surface]) return;
    host.lastSurface = [surface copy];
    [host savePersistedStateWithCompleted:YES surface:host.lastSurface];
}

+ (void)showPreStageOnLaunch:(NSWindow *)window {
    if (![self isEnabled] || !window) return;
    PanelWelcome *host = self.shared;
    if (host.preStageView) return;
    NSView *container = window.contentView.superview ?: window.contentView;
    if (!container) return;
    PanelWelcomePreStageView *stage = [[PanelWelcomePreStageView alloc] initWithFrame:container.bounds];
    stage.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    NSURL *spriteURL = [NSBundle.mainBundle.resourceURL URLByAppendingPathComponent:@"random/waving/00.png"];
    NSImage *sprite = spriteURL ? [[NSImage alloc] initWithContentsOfURL:spriteURL] : nil;
    if (sprite) {
        NSImageView *imageView = [NSImageView imageViewWithImage:sprite];
        imageView.imageScaling = NSImageScaleProportionallyUpOrDown;
        CGFloat w = 142.0, h = 154.0;
        imageView.frame = NSMakeRect(round((NSWidth(stage.bounds) - w) * 0.5),
                                     round((NSHeight(stage.bounds) - h) * 0.5 + 24.0), w, h);
        imageView.autoresizingMask = NSViewMinXMargin | NSViewMaxXMargin | NSViewMinYMargin | NSViewMaxYMargin;
        [stage addSubview:imageView];
    }
    [container addSubview:stage positioned:NSWindowAbove relativeTo:nil];
    host.preStageView = stage;
    [window makeKeyAndOrderFront:nil];
}

+ (void)clearPreStageForWindow:(NSWindow *)window {
    (void)window;
    NSView *stage = self.shared.preStageView;
    if (!stage) return;
    self.shared.preStageView = nil;
    [stage removeFromSuperview];
}

+ (void)configure:(WKWebViewConfiguration *)config onChooseWork:(dispatch_block_t)openWork {
    if (![self isEnabled]) return;
    PanelWelcome *host = self.shared;
    if (openWork) host.chooseWorkHandler = openWork;
    [config.userContentController removeScriptMessageHandlerForName:WelcomeChannel contentWorld:WelcomeWorld()];
    [config.userContentController addScriptMessageHandlerWithReply:host contentWorld:WelcomeWorld() name:WelcomeChannel];
}

+ (void)installScript:(WKUserContentController *)controller {
    if (![self isEnabled]) return;
    WKUserScript *script = [[WKUserScript alloc] initWithSource:self.shared.source
        injectionTime:WKUserScriptInjectionTimeAtDocumentEnd forMainFrameOnly:YES inContentWorld:WelcomeWorld()];
    [controller addUserScript:script];
}

+ (void)bind:(WKWebView *)web surface:(NSString *)surface allows:(WelcomePageCheck)allows {
    if (![self isEnabled]) return;
    PanelWelcomeEntry *entry = [PanelWelcomeEntry new];
    entry.surface = surface;
    entry.allows = allows;
    [self.shared.pages setObject:entry forKey:web];
}

+ (void)detach:(WKUserContentController *)controller {
    if (!controller) return;
    [controller removeScriptMessageHandlerForName:WelcomeChannel contentWorld:WelcomeWorld()];
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message
                 replyHandler:(WelcomeReply)reply {
    (void)controller;
    WKWebView *web = message.webView;
    PanelWelcomeEntry *entry = [self.pages objectForKey:web];
    NSDictionary *body = message.body;
    if (![PanelWelcome isEnabled] || !entry || !message.frameInfo.isMainFrame ||
        !entry.allows(message.frameInfo.request.URL) ||
        ![body isKindOfClass:NSDictionary.class] || ![body[@"action"] isKindOfClass:NSString.class]) {
        reply(@{@"active": @NO}, nil);
        return;
    }
    NSString *action = body[@"action"];
    BOOL workActive = [PetHostProcess.shared isPluginActive:@CHONKYFISH_PLUGIN_WORK];
    if ([action isEqualToString:@"load"]) {
        if (!self.pendingMode) {
            reply(@{@"active": @NO}, nil);
            return;
        }
        NSString *mode = self.pendingMode;
        if ([mode isEqualToString:@"loading"] || [mode isEqualToString:@"handoff"]) {
            self.pendingMode = nil;
        }
        reply(@{
            @"active": @YES,
            @"mode": mode,
            @"surface": entry.surface ?: @"companion",
            @"workAvailable": @(workActive),
            @"locale": PetHostProcess.shared.currentLocale ?: @"zh-CN",
        }, nil);
        return;
    }
    if ([action isEqualToString:@"choose"]) {
        NSString *chosen = [body[@"surface"] isKindOfClass:NSString.class] ? body[@"surface"] : @"companion";
        if (![@[@"companion", @"work"] containsObject:chosen]) chosen = @"companion";
        if ([chosen isEqualToString:@"work"] && !workActive) {
            reply(@NO, nil);
            return;
        }
        self.completed = YES;
        self.lastSurface = chosen;
        [self savePersistedStateWithCompleted:YES surface:chosen];
        if ([chosen isEqualToString:@"work"]) {
            self.pendingMode = @"handoff";
            dispatch_block_t openWork = self.chooseWorkHandler;
            if (openWork) dispatch_async(dispatch_get_main_queue(), openWork);
        } else {
            self.pendingMode = nil;
        }
        reply(@YES, nil);
        return;
    }
    if ([action isEqualToString:@"dismiss"]) {
        if (![self.pendingMode isEqualToString:@"first"]) self.pendingMode = nil;
        reply(@YES, nil);
        return;
    }
    reply(@{@"active": @NO}, nil);
}

@end
