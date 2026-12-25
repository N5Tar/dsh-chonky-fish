#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import "PetSpeechBubbleView.h"

// Use the real two page controllers without activating the desktop or showing native dialogs.
static BOOL testWindowKey = YES;
@interface SilentWindow : NSWindow
@property(nonatomic) int presentations;
@property(nonatomic, strong) NSEvent *probe, *dragged, *forwarded;
@end
@implementation SilentWindow
- (BOOL)isKeyWindow { return testWindowKey; }
- (void)makeKeyAndOrderFront:(id)sender { self.presentations++; }
- (void)performWindowDragWithEvent:(NSEvent *)event { self.dragged = event; }
- (void)sendEvent:(NSEvent *)event {
    if (event == self.probe) self.forwarded = event;
    else [super sendEvent:event];
}
@end

static NSURL *pickedFolder;
static BOOL directoryChooser;
static BOOL confirm;
static BOOL confirmTreeRemoval;
static NSString *promptTitle;
static NSString *promptDetail;
static NSString *promptPaths;
static NSUInteger prompts;
@interface TestPicker : NSObject
@property(nonatomic, copy) NSString *title, *prompt;
@property(nonatomic) BOOL showsHiddenFiles, canChooseDirectories, canChooseFiles, allowsMultipleSelection, canCreateDirectories;
@end
@implementation TestPicker
+ (instancetype)openPanel { return [self new]; }
- (NSModalResponse)runModal {
    directoryChooser = self.canChooseDirectories && self.canCreateDirectories &&
                       !self.canChooseFiles && !self.allowsMultipleSelection;
    return pickedFolder ? NSModalResponseOK : NSModalResponseCancel;
}
- (NSURL *)URL { return pickedFolder; }
@end

@interface TestAlert : NSAlert
@end
@implementation TestAlert
- (NSModalResponse)runModal {
    prompts++;
    promptTitle = self.messageText;
    promptDetail = self.informativeText;
    promptPaths = [self.accessoryView isKindOfClass:NSScrollView.class]
        ? [(NSTextView *)[(NSScrollView *)self.accessoryView documentView] string] : nil;
    if (confirmTreeRemoval && self.buttons.count == 3) return NSAlertThirdButtonReturn;
    return confirm ? NSAlertSecondButtonReturn : NSAlertFirstButtonReturn;
}
@end

static NSURL *openedLink, *revealedPath, *openedDirectory, *openedApplication;
@interface TestWorkspace : NSObject
@end
@implementation TestWorkspace
+ (instancetype)sharedWorkspace { return [self new]; }
- (BOOL)openURL:(NSURL *)url { openedLink = url; return YES; }
- (void)activateFileViewerSelectingURLs:(NSArray<NSURL *> *)urls { revealedPath = urls.firstObject; }
// Use the real app registry, but capture launches instead of opening Terminal on the desktop.
- (NSURL *)URLForApplicationWithBundleIdentifier:(NSString *)identifier {
    return [NSWorkspace.sharedWorkspace URLForApplicationWithBundleIdentifier:identifier];
}
- (NSImage *)iconForFile:(NSString *)path { return [NSWorkspace.sharedWorkspace iconForFile:path]; }
- (void)openURLs:(NSArray<NSURL *> *)urls withApplicationAtURL:(NSURL *)app configuration:(NSWorkspaceOpenConfiguration *)config
    completionHandler:(void (^)(NSRunningApplication *, NSError *))handler {
    openedDirectory = urls.count == 1 ? urls.firstObject : nil;
    openedApplication = app;
    handler(NSRunningApplication.currentApplication, nil);
}
@end

#define NSAlert TestAlert
#define NSOpenPanel TestPicker
#define NSWindow SilentWindow
#define NSApp ((NSApplication *)nil)
#import "PetMenu.m"
#define NSWorkspace TestWorkspace
#import "WorkDetails.m"
#import "WorkWindow.m"
#undef NSWorkspace
#undef NSApp
#undef NSWindow
#undef NSOpenPanel
#undef NSAlert

@interface SilentBubblePanel : PetBubblePanel
@end
@implementation SilentBubblePanel
+ (instancetype)createBubblePanel {
    return [[self alloc] initWithContentRect:NSMakeRect(0,0,220,90) styleMask:NSWindowStyleMaskBorderless
                                    backing:NSBackingStoreBuffered defer:NO];
}
- (void)orderFrontRegardless {}
@end
#define PetBubblePanel SilentBubblePanel
#import "PetBubbleController.m"
#undef PetBubblePanel

static BOOL unlocked = YES;
@interface TestController : WorkWindowController
@end
@implementation TestController
- (BOOL)desktopAvailable { return unlocked; }
@end

#define CHECK(expr) do { if (!(expr)) { fprintf(stderr,"FAIL line %d: %s\n",__LINE__,#expr); return 1; } } while (0)

// Intercept drags and button presses, but exercise real AppKit zoom on the hidden panel.
static void sendPanelClick(NSPoint point, NSInteger clicks) {
    SilentWindow *panel = HomeWindow;
    panel.dragged = panel.forwarded = nil;
    panel.probe = [NSEvent mouseEventWithType:NSEventTypeLeftMouseDown location:point modifierFlags:0
        timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:panel.windowNumber context:nil
        eventNumber:1 clickCount:clicks pressure:1];
    [panel sendEvent:panel.probe];
}

static BOOL forwardsPanelClicks(NSPoint point) {
    for (NSInteger clicks = 1; clicks <= 2; clicks++) {
        sendPanelClick(point, clicks);
        if (HomeWindow.forwarded != HomeWindow.probe || HomeWindow.dragged) return NO;
    }
    return YES;
}

static int checkPanelTitleBar(void) {
    NSWindow *panel = HomeWindow;
    [panel.contentView.superview layoutSubtreeIfNeeded];
    CGFloat top = NSMaxY(panel.contentLayoutRect);
    CGFloat height = NSHeight(panel.contentView.bounds);
    CHECK(height > top);
    CHECK(forwardsPanelClicks(NSMakePoint(150, top - 1)));
    CHECK(forwardsPanelClicks(NSMakePoint(150, top / 2)));
    for (NSNumber *kind in @[@(NSWindowCloseButton), @(NSWindowMiniaturizeButton), @(NSWindowZoomButton)]) {
        NSButton *button = [panel standardWindowButton:kind.unsignedIntegerValue];
        NSPoint center = NSMakePoint(NSMidX(button.bounds), NSMidY(button.bounds));
        CHECK(forwardsPanelClicks([button convertPoint:center toView:nil]));
    }
    NSRect original = panel.frame;
    for (int i = 0; i < 2; i++) {
        [panel.contentView.superview layoutSubtreeIfNeeded];
        CGFloat y = (NSMaxY(panel.contentLayoutRect) + NSHeight(panel.contentView.bounds)) / 2;
        NSPoint point = NSMakePoint(i ? NSWidth(panel.frame) - 100 : 150, y);
        sendPanelClick(point, 1);
        CHECK(HomeWindow.dragged == HomeWindow.probe && !HomeWindow.forwarded);
        sendPanelClick(point, 2);
        CHECK(!HomeWindow.dragged && !HomeWindow.forwarded);
        CHECK(panel.zoomed == (i == 0));
        CHECK(NSEqualRects(original, panel.frame) == (i == 1));
    }
    return 0;
}

static BOOL waitUntil(BOOL (^check)(void), double seconds) {
    NSDate *until = [NSDate dateWithTimeIntervalSinceNow:seconds];
    while (!check() && until.timeIntervalSinceNow > 0)
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.025]];
    return check();
}

static id script(WKWebView *web, NSString *js) {
    __block BOOL done = NO;
    __block id value;
    [web evaluateJavaScript:js completionHandler:^(id output, NSError *error) {
        if (error) NSLog(@"Script error %@", error);
        value = output;
        done = YES;
    }];
    return waitUntil(^BOOL {return done;}, 5) ? value : nil;
}

static BOOL imageLoads(WKWebView *web, NSURL *file) {
    NSURLComponents *url = [NSURLComponents componentsWithURL:file resolvingAgainstBaseURL:YES];
    url.scheme = @CHONKYFISH_WORK_IMAGE_SCHEME;
    __block NSNumber *loaded;
    [web callAsyncJavaScript:@"const img=new Image();img.src=src;return img.decode().then(()=>true,()=>false)"
        arguments:@{@"src":url.string} inFrame:nil inContentWorld:WKContentWorld.pageWorld
        completionHandler:^(id result, NSError *error) { loaded = result; }];
    return waitUntil(^BOOL {return loaded != nil;}, 3) && loaded.boolValue;
}

static id attachmentRequest(WKWebView *web, NSDictionary *request) {
    __block id value;
    [web callAsyncJavaScript:@"return window.webkit.messageHandlers.workAttachments.postMessage(request)"
        arguments:@{@"request": request} inFrame:nil inContentWorld:WKContentWorld.pageWorld
        completionHandler:^(id result, NSError *error) { value = result ?: NSNull.null; }];
    return waitUntil(^BOOL {return value != nil;}, 4) ? value : nil;
}

static int checkTerminal(WKWebView *web, NSURL *project) {
    WorkTabMenu *menu = [WorkTabMenu menuFor:@{@"items":@[@"browser",@"terminal",@"files"], @"disabled":@[@"files"]}];
    CHECK(menu.numberOfItems == 3 && [menu.itemArray[1].keyEquivalent isEqual:@"t"] && !menu.itemArray[2].enabled);
    CHECK([script(web, @"document.getElementById('toggleInspector').click(); true") boolValue]);
    CHECK(waitUntil(^BOOL { return [script(web,@"!!document.querySelector('[data-surface=terminal]')") boolValue]; }, 3));
    CHECK([script(web, @"window.ptyData=''; const receiveTerm=window.workTerminalOutput;"
        "window.workTerminalOutput=(id,data)=>{window.ptyData+=atob(data); receiveTerm(id,data)};"
        "document.querySelector('[data-surface=terminal]').click();true") boolValue]);
    CHECK(waitUntil(^BOOL { return [script(web,@"!!window.ptyData || !!document.querySelector('.terminal-panel [role=status]')") boolValue]; }, 6));
    CHECK([script(web,@"!!window.ptyData && !!document.querySelector('.terminal-surface canvas')") boolValue]);
    CHECK([script(web,@"const inputTerm=document.querySelector('.t3-ghostty-input');"
        "inputTerm.dispatchEvent(new InputEvent('input',{bubbles:true,data:'test -t 0 && test -t 1 && printf \"fish-%s:%s\" shell \"$PWD\" >/dev/tty\\r'}));true") boolValue]);
    BOOL printed = waitUntil(^BOOL { return [script(web,@"new TextDecoder().decode(Uint8Array.from(window.ptyData,c=>c.charCodeAt(0))).includes('fish-shell:' + document.querySelector('.inspector-tab').title)") boolValue]; }, 4);
    CHECK(printed);
    CHECK([script(web, @"document.querySelector('.inspector-tab').title") isEqual:project.path]);
    NSUInteger before = prompts;
    confirm = NO;
    CHECK([script(web, @"document.querySelector('.tab-close').click();true") boolValue]);
    CHECK(waitUntil(^BOOL {return prompts > before;}, 3));
    CHECK([script(web, @"!!document.querySelector('.terminal-panel')") boolValue]);
    confirm = YES;
    CHECK([script(web, @"document.querySelector('.tab-close').click(); window.workTerminalOutput=receiveTerm;true") boolValue]);
    CHECK(waitUntil(^BOOL {return prompts == before + 2;}, 3));
    confirm = NO;
    CHECK(waitUntil(^BOOL { return [script(web,@"document.getElementById('inspector').hidden") boolValue] &&
        ![[CurrentWork.terminals valueForKey:@"shells"] count]; }, 3));
    NSLog(@"PASS Ghostty input, login shell, controlling tty, workspace path and terminal tab teardown");
    return 0;
}

static int checkViewedImages(WKWebView *web, NSDictionary *state, NSURL *inside, NSURL *outside) {
    NSMutableDictionary *thread = [state[@"threads"][0] mutableCopy];
    thread[@"isDraft"] = @NO;
    thread[@"status"] = @"running";
    thread[@"turnId"] = @"turn";
    NSMutableDictionary *snapshot = [state mutableCopy];
    snapshot[@"threads"] = @[thread];
    NSString *temporary = [outside.path stringByReplacingOccurrencesOfString:@"/private/var/" withString:@"/var/"];
    NSDictionary *(^step)(NSString *, NSString *, NSString *) = ^NSDictionary *(NSString *key, NSString *path, NSString *status) {
        return @{@"role":@"step", @"kind":@"read", @"id":key, @"turnId":@"turn", @"provider":@"codex",
                 @"title":@"查看图片", @"summary":path, @"viewedImagePath":path, @"text":@"", @"status":status};
    };
    NSDictionary *first = step(@"a", inside.path, @"completed");
    thread[@"messages"] = @[first, step(@"b", temporary, @"running")];
    [CurrentWork respond:@{@"type":@"update", @"state":snapshot}];
    CHECK(waitUntil(^BOOL { return [script(web,@"!!document.querySelector('#messages .viewed-pending') && "
        "document.querySelectorAll('#messages .viewed-images img').length===1 && "
        "document.querySelector('#messages .viewed-images img').naturalWidth===1") boolValue]; }, 4));
    CHECK([script(web,@"window.firstRead=document.querySelector('.viewed-images img');true") boolValue]);
    thread[@"messages"] = @[first, step(@"b", temporary, @"completed")];
    [CurrentWork respond:@{@"type":@"update", @"state":snapshot}];
    CHECK(waitUntil(^BOOL { return [script(web,@"document.querySelectorAll('.viewed-images img').length===2 && "
        "document.querySelectorAll('.viewed-images img')[1].naturalWidth===1") boolValue]; }, 4));
    CHECK([script(web,@"firstRead===document.querySelector('.viewed-images img') && "
        "document.querySelector('.work-list').hidden && document.querySelector('.work-progress').textContent.startsWith('已读取')") boolValue]);
    CHECK(!imageLoads(web, outside)); // A regular Markdown request is still out of scope.
    CHECK([script(web,@"firstRead.click();true") boolValue]);
    CHECK(waitUntil(^BOOL {return [script(web,@"document.querySelector('dialog[open] .gallery-count')?.textContent==='1 / 2'") boolValue];}, 2));
    CHECK([script(web,@"document.querySelector('dialog[open]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}));true") boolValue]);
    CHECK(waitUntil(^BOOL { return [script(web,@"document.querySelector('dialog[open] img')?.alt==='outside.png'") boolValue]; }, 2));
    CHECK([script(web,@"document.querySelector('dialog[open]').close();document.querySelector('.work-toggle').click();true") boolValue]);
    CHECK([script(web,@"!document.querySelector('.work-list').hidden && document.querySelectorAll('.viewed-images img').length===2") boolValue]);
    NSString *answer = [NSString stringWithFormat:@"![预览](%@)", temporary];
    thread[@"messages"] = [thread[@"messages"] arrayByAddingObject:@{@"role":@"assistant", @"turnId":@"turn", @"id":@"answer", @"text":answer}];
    thread[@"status"] = @"completed";
    thread[@"completedTurns"] = @{@"turn":@{@"startedAt":@"2026-12-15T10:00:00Z", @"completedAt":@"2026-12-15T10:00:04Z"}};
    [CurrentWork respond:@{@"type":@"update", @"state":snapshot}];
    CHECK(waitUntil(^BOOL {return [script(web,@"!!document.querySelector('.turn-fold') && !document.querySelector('.viewed-images,dialog[open]')") boolValue];}, 3));
    CHECK(waitUntil(^BOOL {return [script(web,@"document.querySelector('#messages .chat-markdown img')?.naturalWidth===1") boolValue];}, 4));
    [CurrentWork respond:@{@"type":@"update", @"state":state}];
    CHECK(waitUntil(^BOOL {return [script(web,@"document.getElementById('messages').hidden") boolValue];}, 3));
    return 0;
}

// Exercise the isolated click handler, not just its eventual workLink message.
// Deliver both mouse events directly to this test's hidden web view.
static int checkIssueLink(WKWebView *web, NSURL *file) {
    __block NSArray *point;
    [web callAsyncJavaScript:
        @"document.querySelector('#inspector button[aria-label=关闭侧栏]').click();"
        "const page=document.getElementById('issuePage');page.hidden=false;page.parentElement.classList.add('issue-mode');"
        "const note=document.createElement('article'),body=document.createElement('div'),a=document.createElement('a');"
        "note.className='issue-note';body.className='chat-markdown';a.href=href;a.dataset.line='2';a.textContent='example.js';"
        "body.append(a);note.append(body);page.append(note);"
        "const dialog=document.createElement('dialog');dialog.className='issue-dialog';"
        "dialog.append(body.cloneNode(true));document.body.append(dialog);"
        "const blocked=[a,dialog.querySelector('a')].every(el=>!el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true})));"
        "dialog.remove();const r=a.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;"
        "return blocked && document.elementFromPoint(x,y)===a ? [x,y] : []"
        arguments:@{@"href":file.absoluteString} inFrame:nil inContentWorld:WKContentWorld.pageWorld
        completionHandler:^(id result, NSError *error) { point = result ?: @[]; }];
    CHECK(waitUntil(^BOOL { return point != nil; }, 3) && point.count == 2);
    CHECK([script(web, @"document.getElementById('inspector').hidden") boolValue]);
    CGFloat y = [point[1] doubleValue];
    NSPoint location = [web convertPoint:NSMakePoint([point[0] doubleValue], web.isFlipped ? y : NSHeight(web.bounds)-y) toView:nil];
    for (int i = 0; i < 2; i++) {
        NSEvent *event = [NSEvent mouseEventWithType:i ? NSEventTypeLeftMouseUp : NSEventTypeLeftMouseDown
            location:location modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime
            windowNumber:web.window.windowNumber context:nil eventNumber:i+1 clickCount:1 pressure:i ? 0 : 1];
        if (i) [web mouseUp:event];
        else [web mouseDown:event];
    }
    CHECK(waitUntil(^BOOL { return [script(web,@"document.querySelector('#inspector .is-selected[data-line]')?.textContent==='console.log(n)' && "
        "getComputedStyle(document.getElementById('inspector')).visibility==='visible' && !document.getElementById('issuePage').hidden") boolValue]; }, 4));
    CHECK([script(web,@"(()=>{const p=document.getElementById('issuePage');p.hidden=true;p.replaceChildren();"
        "p.parentElement.classList.remove('issue-mode');return true})()") boolValue]);
    return 0;
}

static int checkWorkLinks(WKWebView *web, NSURL *project, NSDictionary *state) {
    CHECK(CurrentWork.visuals && [script(web,@"!!window.webkit.messageHandlers.workVisual") boolValue]);
    CHECK(CurrentWork.browser && [script(web,@"['workFiles','workBrowser','workAutomation','workDictation','workAttachments','workDetails','workTerminal','workTabMenu'].every(k=>!!window.webkit.messageHandlers[k])") boolValue]);
    CHECK([script(web, @"window.cuaIconTest=false;const icons=window.webkit.messageHandlers.workCodexAppIcon;"
        "Promise.all([icons.postMessage({action:'icon',appId:'com.apple.finder'}),icons.postMessage({action:'icon',name:'Calculator'}),"
        "icons.postMessage({action:'icon',name:'../../Applications/Calculator'}),icons.postMessage({action:'icon',appId:'file:///tmp'})])"
        ".then(([finder,calculator,path,url])=>{window.cuaIconTest=finder.icon.startsWith('data:image/png;base64,')&&"
        "calculator.icon.startsWith('data:image/png;base64,')&&!path.icon&&!url.icon});true") boolValue]);
    CHECK(waitUntil(^BOOL { return [script(web,@"window.cuaIconTest") boolValue]; }, 3));
    CHECK([script(web,@"!window.webkit.messageHandlers.workLink") boolValue]);
    CHECK([script(web,@"(()=>{const a=document.createElement('a');a.href='https://example.invalid';"
        "document.getElementById('messages').append(a);const ok=!a.dispatchEvent(new MouseEvent('click',"
        "{bubbles:true,cancelable:true}));a.remove();return ok})()") boolValue]);
    CHECK(!openedLink);
    for (NSString *invalid in @[@"javascript:alert(1)", @"data:text/plain,x", @"https://me@host/",
                               @"https://host/path%0a", @"file://remote/share", @"custom://app"]) {
        CHECK(!WorkLinkDestination(invalid, CurrentWork.workLinkRoots, NO));
    }
    testWindowKey = NO;
    [CurrentWork activateWorkLink:@{@"href":@"https://example.invalid/",@"external":@YES,@"line":@0}];
    CHECK(!openedLink);
    testWindowKey = YES;
    [web evaluateJavaScript:@"window.webkit.messageHandlers.workLink.postMessage({href:'https://example.invalid/test',external:true,line:0})"
        inFrame:nil inContentWorld:WKContentWorld.defaultClientWorld completionHandler:nil];
    CHECK(waitUntil(^BOOL {return [openedLink.absoluteString isEqual:@"https://example.invalid/test"];}, 2));
    NSData *png = [[NSData alloc] initWithBase64EncodedString:
        @"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=" options:0];
    NSURL *inside = [project URLByAppendingPathComponent:@"预览 1.png"];
    NSURL *outside = [project.URLByDeletingLastPathComponent URLByAppendingPathComponent:@"outside.png"];
    NSURL *link = [project URLByAppendingPathComponent:@"shortcut.png"];
    NSURL *wrong = [project URLByAppendingPathComponent:@"mismatch.gif"];
    CHECK([png writeToURL:inside atomically:YES] && [png writeToURL:outside atomically:YES] && [png writeToURL:wrong atomically:YES]);
    CHECK([NSFileManager.defaultManager createSymbolicLinkAtURL:link withDestinationURL:outside error:NULL]);
    NSDictionary *request = @{@"action":@"import", @"name":@"粘贴 1.png", @"data":[png base64EncodedStringWithOptions:0]};
    NSDictionary *imported = attachmentRequest(web, request);
    CHECK([imported isKindOfClass:NSDictionary.class] && [imported[@"kind"] isEqual:@"image"]);
    CHECK([imported[@"path"] hasPrefix:CurrentWork.attachments.directory]);
    CHECK([attachmentRequest(web, request) isEqual:imported]);
    NSURL *sourceImage = [NSURL fileURLWithPath:imported[@"path"]];
    NSURLComponents *components = [NSURLComponents componentsWithURL:sourceImage resolvingAgainstBaseURL:YES];
    components.scheme = @CHONKYFISH_WORK_IMAGE_SCHEME;
    NSString *type;
    CHECK(WorkLinkDestination(components.string, @[CurrentWork.attachments.directory], YES));
    CHECK([WorkImageData(sourceImage, &type) isEqual:png]);
    CHECK(imageLoads(web, sourceImage));
    CHECK((attachmentRequest(web, @{@"action":@"import", @"name":@"../escape", @"data":@"YWJj"}) == NSNull.null));
    NSDictionary *lookup = @{@"action":@"suggest", @"root":project.path, @"trigger":@"@", @"query":@"预览"};
    NSArray *rows = attachmentRequest(web, lookup);
    CHECK([rows isKindOfClass:NSArray.class] && [rows.firstObject[@"path"] isEqual:inside.path]);
    CHECK((attachmentRequest(web, @{@"action":@"suggest", @"root":@"/", @"trigger":@"@", @"query":@""}) == NSNull.null));
    testWindowKey = NO;
    CHECK(attachmentRequest(web, request) == NSNull.null);
    testWindowKey = YES;
    [CurrentWork activateWorkLink:@{@"href":outside.absoluteString,@"external":@YES,@"line":@0}];
    CHECK([revealedPath.path isEqual:outside.path]);
    [CurrentWork activateWorkLink:@{@"href":link.absoluteString,@"external":@YES,@"line":@0}];
    CHECK([revealedPath.path isEqual:link.path]);
    revealedPath = nil;
    [CurrentWork activateWorkLink:@{@"href":inside.absoluteString,@"external":@NO,@"line":@0}];
    CHECK(waitUntil(^BOOL { return [script(web,@"document.querySelector('#inspector .preview-media img')?.naturalWidth===1") boolValue]; }, 4));
    CHECK(!revealedPath);
    [CurrentWork activateWorkLink:@{@"href":inside.absoluteString,@"external":@YES,@"line":@0}];
    CHECK([revealedPath.path isEqual:inside.path]);
    NSURL *source = [project URLByAppendingPathComponent:@"example.js"];
    CHECK([@"const n = 2;\nconsole.log(n)" writeToURL:source atomically:YES encoding:NSUTF8StringEncoding error:NULL]);
    CHECK(checkIssueLink(web, source) == 0);
    CHECK([script(web,@"document.getElementById('showFiles').click(); true") boolValue]);
    CHECK(waitUntil(^BOOL { return [script(web,@"!!document.querySelector('#inspector .file-tree-row button[title$=\"example.js\"]')") boolValue]; }, 4));
    CHECK([script(web,@"document.querySelector('#inspector .file-tree-row button[title$=\"example.js\"]').click();true") boolValue]);
    CHECK(waitUntil(^BOOL { return [script(web,@"!!document.querySelector('#inspector .preview-source')") boolValue]; }, 4));
    CHECK([script(web,@"document.querySelectorAll('#inspector [data-tab-id]').length===3") boolValue]);
    [CurrentWork activateWorkLink:@{@"href":outside.absoluteString,@"external":@NO,@"line":@0}];
    CHECK(waitUntil(^BOOL { return [script(web,@"document.querySelector('#inspector .preview-media img')?.naturalWidth===1") boolValue]; }, 4));
    // A temporary sparse file exercises the native large-file fallback.
    NSURL *large = [outside.URLByDeletingLastPathComponent URLByAppendingPathComponent:@"large.txt"];
    CHECK([[NSData data] writeToURL:large atomically:NO]);
    NSFileHandle *largeFile = [NSFileHandle fileHandleForWritingToURL:large error:NULL];
    CHECK([largeFile truncateAtOffset:CHONKYFISH_WORK_PREVIEW_BYTES + 1 error:NULL]);
    [largeFile closeAndReturnError:NULL];
    CHECK([script(web,@"Object.defineProperty(document,'hidden',{value:false,configurable:true});true") boolValue]);
    [CurrentWork activateWorkLink:@{@"href":large.absoluteString,@"external":@NO,@"line":@0}];
    CHECK(waitUntil(^BOOL { return [CurrentWork.files.quickLook.previewItem.previewItemURL.path isEqual:large.path]; },4));
    CHECK(CurrentWork.files.quickLook.superview == web);
    openedLink = nil;
    [CurrentWork activateWorkLink:@{@"href":@"http://127.0.0.1:1/",@"external":@NO,@"line":@0}];
    CHECK(waitUntil(^BOOL { return [script(web,@"document.querySelector('#inspector input[type=url]')?.value==='http://127.0.0.1:1/'") boolValue]; }, 4));
    CHECK(!CurrentWork.files.quickLook);
    CHECK([script(web,@"delete document.hidden") boolValue]);
    CHECK(!openedLink);
    CHECK([script(web,@"document.querySelector('#inspector button[aria-label=关闭侧栏]').click();document.getElementById('inspector').hidden") boolValue]);
    NSURL *svg = [project URLByAppendingPathComponent:@"示例.svg"];
    NSString *vector = @"<svg xmlns='http://www.w3.org/2000/svg' width='8' height='8'><script>parent.unsafe=true</script></svg>";
    CHECK([vector writeToURL:svg atomically:YES encoding:NSUTF8StringEncoding error:NULL]);
    CHECK(imageLoads(web, svg) && [script(web, @"!window.unsafe") boolValue]);
    CHECK(imageLoads(web, inside));
    CHECK(!imageLoads(web, link) && !imageLoads(web, outside) && !imageLoads(web, wrong));
    CHECK(checkViewedImages(web, state, inside, outside) == 0);
    // A checkout is a separate allowed root only for the selected live binding.
    NSArray *original = CurrentWork.threads;
    NSMutableDictionary *thread = [original.firstObject mutableCopy];
    NSURL *checkout = [project.URLByDeletingLastPathComponent URLByAppendingPathComponent:@"fish-测试 John's worktree" isDirectory:YES];
    CHECK([NSFileManager.defaultManager createDirectoryAtURL:checkout withIntermediateDirectories:NO attributes:nil error:NULL]);
    NSURL *image = [checkout URLByAppendingPathComponent:@"sample.png"];
    CHECK([png writeToURL:image atomically:YES]);
    thread[@"worktreeCleaned"] = thread[@"worktreeUnavailable"] = @NO;
    CurrentWork.threads = @[thread];
    thread[@"worktreePath"] = NSNull.null;
    CHECK([CurrentWork.workLinkRoots.lastObject isEqual:project.path]);
    thread[@"worktreePath"] = checkout.path;
    CHECK([CurrentWork.workLinkRoots.lastObject isEqual:checkout.path]);
    openedDirectory = nil;
    NSDictionary *launch = @{@"action":@"openEditor", @"id":@"com.apple.Terminal", @"cwd":checkout.path};
    [WorkDetails handle:launch directory:CurrentWork.workLinkRoots.lastObject reply:^(id result, NSString *error) {}];
    CHECK(openedDirectory.isFileURL && openedDirectory.hasDirectoryPath && [openedDirectory.path isEqual:checkout.path]);
    CHECK([[NSBundle bundleWithURL:openedApplication].bundleIdentifier isEqual:@"com.apple.Terminal"]);
    CHECK(imageLoads(web, image));
    thread[@"worktreeCleaned"] = @YES;
    CHECK([CurrentWork.workLinkRoots.lastObject isEqual:project.path]);
    openedDirectory = nil;
    [WorkDetails handle:launch directory:CurrentWork.workLinkRoots.lastObject reply:^(id result, NSString *error) {}];
    CHECK(!openedDirectory);
    CHECK(!WorkLinkDestination(image.absoluteString, CurrentWork.workLinkRoots, NO));
    CurrentWork.threads = original;
    NSFileHandle *handle = [NSFileHandle fileHandleForWritingToURL:image error:NULL];
    CHECK([handle truncateAtOffset:CHONKYFISH_WORK_MAX_IMAGE_BYTES + 1 error:NULL]);
    [handle closeAndReturnError:NULL];
    NSString *mime = nil;
    CHECK(!WorkImageData(image, &mime));
    NSLog(@"PASS scoped Markdown and CLI images, pending reads, gallery navigation, turn fold, symlink and format checks");
    return 0;
}

static NSDictionary *request(WKWebView *web, NSDictionary *body) {
    NSMutableDictionary *message = [body mutableCopy];
    if (!message[@"requestId"]) message[@"requestId"] = @"integration";
    [web callAsyncJavaScript:@"window.sample=null;window.webkit.messageHandlers.work.postMessage(message)"
                   arguments:@{@"message":message} inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
    if (!waitUntil(^BOOL {return [script(web, @"!!window.sample") boolValue];}, 4)) return nil;
    return script(web, @"window.sample");
}

static BOOL selectDefaultModel(WKWebView *web, NSString *provider) {
    NSString *js = [NSString stringWithFormat:
        @"(() => {const picker=document.getElementById('modelPicker'); picker.click();"
        @"const tab=document.querySelector('#modelGroups [data-cli=\"%@\"]'); tab.click();"
        @"const row=document.querySelector('#modelMenu [data-provider=\"%@\"][data-model=\"\"]:enabled');"
        @"if (tab.getAttribute('aria-pressed')!=='true' || !row?.getClientRects().length) return false;"
        @"row.click(); picker.click(); return picker.dataset.provider==='%@' && picker.dataset.model==='';})()",
        provider, provider, provider];
    return [script(web, js) boolValue];
}

static int checkAppearance(WKWebView *work, WKWebView *home) {
    CHECK(waitUntil(^BOOL { return [script(work,@"document.querySelector('[data-panel=appearance]')?.dataset.available==='true'") boolValue]; },4));
    CHECK([script(work,@"!window.webkit.messageHandlers.fishAppearance && !window.fishApplyAppearance && !document.querySelector('.fish-open')") boolValue]);
    CHECK([script(work,@"document.getElementById('settings').click();document.querySelector('[data-setting=appearance]').click();true") boolValue]);
    CHECK(waitUntil(^BOOL { return [script(work,@"window.skin=document.querySelector('[data-panel=appearance]')?.shadowRoot;"
        @"!!skin && skin.querySelectorAll('[data-skin]').length===5 && skin.querySelectorAll('.orb').length===10 && skin.querySelectorAll('.mode').length===3") boolValue]; },5));
    CHECK([script(work,@"window.option = text => [...skin.querySelectorAll('button')].find(b=>b.textContent===text);"
        @"option('浅色').click();true") boolValue]);
    CHECK(waitUntil(^BOOL { return [script(work,@"document.documentElement.dataset.fish==='light'") boolValue]; },2));
    CHECK([script(work,@"skin.querySelector('[data-skin=dafeiyu-armor] [data-half=light]').click();true") boolValue]);
    CHECK(waitUntil(^BOOL {return [script(work,@"getComputedStyle(document.documentElement,'::before').backgroundImage.includes('dafeiyu-armor') && "
        @"skin.querySelector('.preview img')?.naturalWidth>0 && !!skin.querySelector('[data-skin=default] [data-half=dark][aria-pressed=true]')") boolValue];},3));
    CHECK(waitUntil(^BOOL { return [script(home,@"getComputedStyle(document.documentElement,'::before').backgroundImage.includes('dafeiyu-armor')") boolValue]; },4));
    CHECK([script(work,@"getComputedStyle(document.documentElement,'::before').position==='fixed' && "
        @"document.body.getBoundingClientRect().top>0 && Math.abs(document.body.getBoundingClientRect().bottom-innerHeight)<1") boolValue]);
    CHECK([script(work,@"option('本地图片').click(); true") boolValue]);
    CHECK(waitUntil(^BOOL { return [script(work,@"var current=skin.querySelector('.preview img');"
        @"!!current && current.naturalWidth>0 && !current.src.includes('armor')") boolValue]; },3));
    CHECK([script(work,@"window.wall=skin.querySelector('.preview img').src;option('导出当前主题').click();true") boolValue]);
    CHECK(waitUntil(^BOOL { return [script(work,@"!skin.querySelector('fieldset').disabled") boolValue]; },3));
    CHECK([script(work,@"option('添加主题').click();true") boolValue]);
    CHECK(waitUntil(^BOOL { return [script(work,@"!!option('保存主题')") boolValue]; },4));
    CHECK([script(work,@"option('保存主题').click();true") boolValue]);
    CHECK(waitUntil(^BOOL { return [script(work,@"skin.querySelectorAll('[data-skin]').length===6 && "
        @"skin.querySelector('.preview img')?.naturalWidth>0 && skin.querySelector('.preview img').src!==wall") boolValue]; },4));
    CHECK([script(work,@"skin.querySelector('[data-skin]:last-child .tile-caption button').click();true") boolValue]);
    CHECK(waitUntil(^BOOL {return [script(work,@"!!option('删除主题')") boolValue];},2));
    CHECK([script(work,@"option('删除主题').click();true") boolValue]);
    CHECK(waitUntil(^BOOL {return [script(work,@"!!option('确认删除')") boolValue];},2));
    CHECK([script(work,@"option('确认删除').click();true") boolValue]);
    CHECK(waitUntil(^BOOL { return [script(work,@"skin.querySelectorAll('[data-skin]').length===5") boolValue]; },2));
    CHECK([script(work,@"skin.querySelector('[data-skin=dafeiyu-armor] .whole').click();true") boolValue]);
    CHECK(waitUntil(^BOOL {return [script(work,@"getComputedStyle(document.documentElement,'::before').backgroundImage.includes('dafeiyu-armor')") boolValue];},3));
    CHECK([script(work,@"document.getElementById('closeSettings').click();true") boolValue]);
    NSLog(@"PASS settings, dual-mode previews, panel skin, companion/work sync, pick, export, import and removal");
    return 0;
}

static int run(BOOL enabled, NSURL *project) {
    PetHostProcess *companion = PetHostProcess.shared;
    NSInteger port = [companion ensureRunningPort];
    CHECK(port && WorkEnabled() == enabled);
    NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
    [defaults setObject:@"chat" forKey:LastCompanionPage]; // Disabled pages never override the fallback.
    [defaults setBool:!enabled forKey:LastPageIsWork];
    PetOpenMenu(nil);
    CHECK(waitUntil(^BOOL {return HomeWindow && ![(WKWebView *)HomeWindow.contentView isLoading];}, 6));
    WKWebView *home = (WKWebView *)HomeWindow.contentView;
    CHECK([home.URL isEqual:PageURL(port,@CHONKYFISH_ROUTE_PAGE)]);
    CHECK([script(home,@"!!window.webkit.messageHandlers.openWork") boolValue] == enabled);
    CHECK([script(home,@"!!document.getElementById('open-work')") boolValue] == enabled);
    CHECK(![script(home,@"!!window.webkit.messageHandlers.work") boolValue]);
    if (!enabled) {
        CHECK(![script(home,@"!!document.querySelector('.companion-preferences')") boolValue]);
        OpenWorkWindow();
        CHECK(!CurrentWork);
        NSLog(@"PASS disabled plugin has no window, button or bridge");
        return 0;
    }
    CHECK(!CurrentWork);
    NSWindow *panel = HomeWindow;
    CHECK(checkPanelTitleBar() == 0);
    PetOpenPlugins();
    CHECK(waitUntil(^BOOL {return !home.loading && [home.URL isEqual:PageURL(port,@CHONKYFISH_ROUTE_PLUGINS)];},5));
    CHECK([[defaults stringForKey:LastCompanionPage] isEqual:@"plugins"]);
    CHECK([script(home,@"(()=>{const filter=document.getElementById('plugin-filter');"
        "const button=filter.parentNode.querySelector('.cf-dropdown-trigger');"
        "if(!button?.offsetWidth || getComputedStyle(filter).pointerEvents!=='none')return false;"
        "button.click();const menu=document.getElementById(button.getAttribute('aria-controls'));"
        "menu.querySelectorAll('[role=option]')[1].click();"
        "return filter.value==='active' && button.textContent==='已启用' && "
        "Array.from(document.querySelectorAll('.plugin-row')).every(row=>row.hidden===(row.dataset.status!=='active'))})()") boolValue]);
    CHECK([script(home,@"window.marker='unchanged'; true") boolValue]);
    [panel close];
    PetOpenMenu(nil);
    PetOpenPlugins();
    CHECK(HomeWindow == panel && HomeWindow.contentView == home && !home.loading);
    CHECK([script(home,@"window.marker") isEqual:@"unchanged"]);
    CHECK([script(home,@"window.webkit.messageHandlers.openWork.postMessage({});true") boolValue]);
    CHECK(!waitUntil(^BOOL {return !!CurrentWork;}, .25));
    [home callAsyncJavaScript:@"history.replaceState(null,'',path);window.webkit.messageHandlers.openWork.postMessage({})"
                     arguments:@{@"path":@CHONKYFISH_ROUTE_PAGE} inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
    CHECK(!waitUntil(^BOOL {return !!CurrentWork;}, .25));
    PetOpenMenu(nil);
    CHECK(waitUntil(^BOOL {return !home.loading && [home.URL isEqual:PageURL(port,@CHONKYFISH_ROUTE_PLUGINS)];},5));
    CHECK([script(home,@"document.querySelector('.desktop-back').click();true") boolValue]);
    CHECK(waitUntil(^BOOL {return !home.loading && [home.URL isEqual:PageURL(port,@CHONKYFISH_ROUTE_PAGE)] &&
        [script(home,@"!!document.getElementById('open-work')") boolValue];},5));
    CHECK([script(home,@"document.getElementById('open-work').click();true") boolValue]);
    CHECK(waitUntil(^BOOL {return CurrentWork && !CurrentWork.web.loading && CurrentWork.web.URL;}, 6));
    WKWebView *work = CurrentWork.web;
    CHECK(work != home && CurrentWork.window == panel && HomeWindow.contentView == work && [work.URL isEqual:CurrentWork.document]);
    CHECK(work.URL.isFileURL && !work.configuration.websiteDataStore.persistent);
    CHECK(checkAppearance(work,home) == 0);
    CHECK(checkPanelTitleBar() == 0);
    NSLog(@"PASS native title bar drag, zoom and restore, traffic lights and content input on both panel pages");
    CHECK(![script(work,@"!!window.webkit.messageHandlers.desktopPlugins || !!window.webkit.messageHandlers.openWork") boolValue]);
    CHECK(waitUntil(^BOOL {return [script(work,@"!!document.querySelector('#choose:not(:disabled)')") boolValue];},5));
    NSTask *worker = [CurrentWork.host valueForKey:@"task"];
    NSTask *pet = [companion valueForKey:@"task"];
    CHECK(worker.running && pet.running && worker.processIdentifier != pet.processIdentifier);
    CHECK(worker.standardInput != pet.standardInput && worker.standardOutput != pet.standardOutput);
    CHECK(!worker.environment[@"COMPANION_TEST_ONLY"] && [worker.environment[@"PATH"] isEqual:@"/usr/bin:/bin"]);
    CHECK([worker.environment[@"CODEX_HOME"] isEqual:[worker.environment[@"HOME"] stringByAppendingPathComponent:@"custom-codex"]]);
    CHECK([worker.environment[@"CHONKYFISH_WORK_PLUGINS"] isEqual:@"work.workspace,work.visual,work.inspector,work.files,work.browser,work.browser.automation,work.background,work.usage,work.codex,work.agy,work.dsh,work.grok,work.cursor,work.attachments,work.dictation,work.details,work.terminal,work.issues,work.tasks"]);
    CHECK([worker.environment[@"CHONKYFISH_WORK_BROWSER"] hasSuffix:@"/" CHONKYFISH_WORK_BROWSER_TOOL]);
    CHECK([worker.environment[@"CHONKYFISH_WORK_VISUAL"] hasSuffix:@"/" CHONKYFISH_WORK_VISUAL_TOOL]);
    CHECK([worker.environment[@"CHONKYFISH_WORK_ISSUE"] hasSuffix:@"/" CHONKYFISH_WORK_ISSUE_TOOL]);
    CHECK(!worker.environment[@"CHONKYFISH_WORK_MUTE"] && !companion.isCompanionReadOnly);
    CHECK([script(work,@"const receive=window.receiveWork;window.receiveWork=r=>{if(r.requestId==='integration')window.sample=r;else receive(r)};true") boolValue]);

    NSDictionary *response = request(work,@{@"type":@"openProject", @"path":project.path});
    CHECK([response[@"ok"] isEqual:@NO]);
    response = request(work,@{@"type":@"chooseProject", @"path":project.path});
    CHECK([response[@"ok"] isEqual:@NO]);
    response = request(work,@{@"type":@"refreshModels", @"provider":@"codex"});
    CHECK([response[@"error"] isEqual:@"工作台请求无效。"]);
    response = request(work,@{@"type":@"setLocale", @"locale":@"fr"});
    CHECK([response[@"ok"] isEqual:@NO] && [response[@"error"] isEqual:@"工作台请求无效。"]);
    response = request(work,@{@"type":@"setLocale", @"locale":@"en", @"extra":@1});
    CHECK([response[@"ok"] isEqual:@NO] && [response[@"error"] isEqual:@"工作台请求无效。"]);
    response = request(work,@{@"type":@"setLocale", @"locale":@"en"});
    CHECK([response[@"ok"] boolValue] && [response[@"state"][@"locale"] isEqual:@"en"] && [response[@"state"][@"resolvedLocale"] isEqual:@"en"]);
    CHECK(waitUntil(^BOOL { return PetHostProcess.shared.isEnglish && [HomeWindow.title isEqual:@"ChonkyFish · Workbench"]; }, 3));
    response = request(work,@{@"type":@"setLocale", @"locale":@"zh-CN"});
    CHECK([response[@"ok"] boolValue] && [response[@"state"][@"locale"] isEqual:@"zh-CN"] && [response[@"state"][@"resolvedLocale"] isEqual:@"zh-CN"]);
    CHECK(waitUntil(^BOOL { return !PetHostProcess.shared.isEnglish && [HomeWindow.title isEqual:@"大肥鱼 · 工作台"]; }, 3));
    response = request(work,@{@"type":@"setLocale", @"locale":@"system"});
    CHECK([response[@"ok"] boolValue] && [response[@"state"][@"locale"] isEqual:@"system"] && [response[@"state"][@"resolvedLocale"] isEqual:@"zh-CN"]);
    NSUInteger memoryPrompts = prompts;
    response = request(work,@{@"type":@"memories", @"input":@{@"action":@"status"}});
    CHECK([response[@"ok"] boolValue] && ![response[@"data"][@"enabled"] boolValue] && prompts == memoryPrompts);
    response = request(work,@{@"type":@"memories", @"input":@{@"action":@"reset"}});
    CHECK(![response[@"ok"] boolValue] && prompts == memoryPrompts);
    testWindowKey = NO;
    response = request(work,@{@"type":@"refreshModels"});
    CHECK([response[@"ok"] boolValue] && ![response[@"state"][@"threads"] count]);
    testWindowKey = YES;
    CHECK([request(work,@{@"type":@"chooseProject"})[@"cancelled"] boolValue]);
    CHECK(directoryChooser);
    pickedFolder = project;
    CHECK([script(work,@"document.getElementById('choose').click();true") boolValue]);
    CHECK(waitUntil(^BOOL {
        return [script(work, @"!document.getElementById('draftBox').hidden && !document.getElementById('createThread') && "
            @"document.activeElement === document.getElementById('draft') && !document.activeElement.disabled") boolValue];
    }, 4));
    response = request(work,@{@"type":@"snapshot"});
    CHECK([response[@"ok"] boolValue] && [response[@"state"][@"projects"][0][@"path"] isEqual:project.path]);
    CHECK(![response[@"state"][@"threads"] count]);
    NSString *projectID = response[@"state"][@"projects"][0][@"id"];
    CHECK([response[@"state"][@"details"] boolValue]);
    CHECK(waitUntil(^BOOL { return [script(work,@"!document.getElementById('toggleDetails').hidden") boolValue]; }, 4));
    CHECK([script(work,@"if (!document.querySelector('.dt-card')) document.getElementById('toggleDetails').click();true") boolValue]);
    CHECK(waitUntil(^BOOL {
        return [script(work,@"!!document.querySelector('.dt-open img') && !!document.querySelector('.dt-import') && "
            @"!document.querySelector('.dt-card .dt-muted,.dt-card .dt-error')") boolValue];
    }, 4));
    CHECK([script(work,@"[...document.querySelectorAll('.dt-card button:enabled')].find(b=>b.textContent==='在终端中打开').click();true") boolValue]);
    CHECK(waitUntil(^BOOL { return [openedDirectory.path isEqual:project.path]; }, 4));
    CHECK([[NSBundle bundleWithURL:openedApplication].bundleIdentifier isEqual:@"com.apple.Terminal"]);
    NSDictionary *query = @{@"type":@"threadDetails", @"projectId":projectID, @"threadId":NSUUID.UUID.UUIDString.lowercaseString,
        @"workspaceId":@"", @"input":@{@"action":@"info"}};
    CHECK([request(work,query)[@"data"][@"cwd"] isEqual:project.path]);
    NSMutableDictionary *invalidDetails = [query mutableCopy];
    invalidDetails[@"projectId"] = NSUUID.UUID.UUIDString.lowercaseString;
    CHECK([request(work,invalidDetails)[@"ok"] isEqual:@NO]);
    testWindowKey = NO;
    invalidDetails = [query mutableCopy];
    invalidDetails[@"input"] = @{@"action":@"saveScript",@"script":@{@"name":@"ignored",@"command":@"pwd"}};
    CHECK([request(work,invalidDetails)[@"ok"] isEqual:@NO]);
    testWindowKey = YES;
    CHECK([script(work,@"document.getElementById('toggleDetails').click();true") boolValue]);
    NSLog(@"PASS native details, installed editors, current directory and foreground-only mutations");

    NSDictionary *session = @{@"type":@"saveSessionDraft", @"threadId":@"86c71f0c-cb37-48f4-94bd-92125f95efce",
        @"projectId":projectID, @"provider":@"codex", @"draft":@"桥接校验"};
    for (NSDictionary *invalid in @[
        @{@"threadId":[session[@"threadId"] uppercaseString]},
        @{@"threadId":@"86c71f0c-cb37-38f4-94bd-92125f95efce"}, @{@"threadId":@"86c71f0c-cb37-48f4-14bd-92125f95efce"},
        @{@"projectId":@"../project"}, @{@"provider":@"other"}, @{@"draft":@NO},
        @{@"model":@NO}, @{@"model":@"-model"}, @{@"model":@"org/model\n"}, @{@"model":@"vendor model"},
        @{@"model":[@"x" stringByPaddingToLength:CHONKYFISH_WORK_MAX_REQUEST_ID+1 withString:@"x" startingAtIndex:0]},
        @{@"model":@"demo-model", @"expectedModel":@"demo-model"},
        @{@"draft":[@"x" stringByPaddingToLength:CHONKYFISH_WORK_MAX_DRAFT+1 withString:@"x" startingAtIndex:0]},
        @{@"draft":@"a\0b"}, @{@"path":project.path}, @{@"expectedProvider":@"agy"}
    ]) {
        NSMutableDictionary *bad = [session mutableCopy];
        [bad addEntriesFromDictionary:invalid];
        response = request(work, bad);
        CHECK([response[@"ok"] isEqual:@NO] && [response[@"error"] isEqual:@"工作台请求无效。"]);
    }
    response = request(work,@{@"type":@"createThread",@"provider":@"other",@"projectId":projectID});
    CHECK([response[@"ok"] isEqual:@NO]);
    response = request(work,@{@"type":@"createThread",@"provider":@"codex",@"projectId":projectID});
    NSString *thread = response[@"threadId"];
    CHECK(thread && [response[@"ok"] boolValue]);
    response = request(work,@{@"type":@"deleteThread",@"threadId":thread});
    CHECK([response[@"cancelled"] boolValue]);
    CHECK([promptTitle isEqual:@"丢弃这份草稿？"]);
    confirm = YES;
    response = request(work,@{@"type":@"deleteThread",@"threadId":thread});
    CHECK([response[@"ok"] boolValue] && ![response[@"state"][@"threads"] count]);
    confirm = NO;
    response = request(work,@{@"type":@"removeProject",@"projectId":projectID});
    CHECK([response[@"cancelled"] boolValue]);
    CHECK([promptDetail containsString:@"本机 CLI 登录状态不受影响"]);
    CHECK([script(work,@"document.getElementById('new').click();true") boolValue]);
    CHECK(selectDefaultModel(work, @"agy"));
    CHECK(![request(work,@{@"type":@"snapshot"})[@"state"][@"threads"] count]);
    CHECK([script(work,@"const field=document.getElementById('draft');field.value='本机草稿';field.dispatchEvent(new Event('input'));true") boolValue]);
    testWindowKey = NO;
    CHECK(waitUntil(^BOOL {return CurrentWork.threads.count == 1;}, 4));
    testWindowKey = YES;
    response = request(work,@{@"type":@"snapshot"});
    CHECK([response[@"state"][@"threads"] count] == 1);
    NSDictionary *saved = response[@"state"][@"threads"][0];
    CHECK([saved[@"provider"] isEqual:@"agy"] && [saved[@"draft"] isEqual:@"本机草稿"]);
    CHECK(waitUntil(^BOOL { return [script(work,@"!!document.querySelector('#issuePanel button[aria-label=关联议题]')") boolValue]; }, 4));
    CHECK([script(work,@"document.querySelector('#issuePanel button').click();true") boolValue]);
    CHECK(waitUntil(^BOOL { return [script(work,@"!!document.querySelector('.issue-popover button')") boolValue]; }, 3));
    CHECK([script(work,@"[...document.querySelectorAll('.issue-popover button')].find(b=>b.textContent==='新建并关联').click();true") boolValue]);
    CHECK(waitUntil(^BOOL { return [script(work,@"!!document.querySelector('.issue-dialog input')") boolValue]; }, 3));
    CHECK([script(work,@"document.querySelector('.issue-dialog input').value='同一测试'; document.querySelector('.issue-dialog form').requestSubmit();true") boolValue]);
    CHECK(waitUntil(^BOOL {return [script(work,@"!!document.querySelector('#issuePanel .issue-number')") boolValue];}, 4));
    response = request(work,@{@"type":@"snapshot"});
    NSDictionary *issue = [response[@"state"][@"issues"] firstObject];
    CHECK([issue[@"title"] isEqual:@"同一测试"] && [issue[@"threadIds"] isEqual:@[saved[@"id"]]]);
    NSDictionary *issueQuery = @{@"type":@"issues", @"input":@{@"action":@"read", @"issueId":issue[@"id"]}};
    CHECK([request(work,issueQuery)[@"data"][@"notes"] isEqual:@[]]);
    NSDictionary *stale = @{@"type":@"issues", @"threadId":thread, @"input":@{@"action":@"link", @"issueId":issue[@"id"]}};
    CHECK([request(work,stale)[@"ok"] isEqual:@NO]);
    testWindowKey = NO;
    NSDictionary *dropIssue = @{@"type":@"issues", @"input":@{@"action":@"delete", @"issueId":issue[@"id"]}};
    CHECK([request(work,dropIssue)[@"ok"] isEqual:@NO]);
    testWindowKey = YES;
    response = request(work,dropIssue);
    CHECK([response[@"ok"] boolValue] && ![response[@"state"][@"issues"] count]);
    NSLog(@"PASS issue panel, native selection binding and foreground-only issue mutation");
    CHECK(checkTerminal(work, project) == 0);
    CHECK(checkWorkLinks(work, project, response[@"state"]) == 0);
    CHECK([saved[@"isDraft"] isEqual:@YES] && ![saved[@"messages"] count] && !CurrentWork.hasLiveWork);
    CHECK(selectDefaultModel(work, @"codex"));
    CHECK(waitUntil(^BOOL {return [[CurrentWork thread:saved[@"id"]][@"provider"] isEqual:@"codex"];}, 4));
    CHECK([script(work,@"field.value==='本机草稿'") boolValue]);
    CHECK(selectDefaultModel(work, @"agy"));
    CHECK(waitUntil(^BOOL {return [[CurrentWork thread:saved[@"id"]][@"provider"] isEqual:@"agy"];}, 4));
    CHECK([script(work, @"!field.dispatchEvent(new KeyboardEvent('keydown',{key:'n',metaKey:true,bubbles:true,cancelable:true})) && "
        @"document.activeElement===field && !field.value && !document.querySelector('#projects .thread') && "
        @"document.querySelectorAll('#projects .draft-row').length===1") boolValue]);
    CHECK([script(work, @"document.querySelector('#projects .draft-row').click();field.value==='本机草稿' && "
        @"document.getElementById('modelPicker').dataset.provider==='agy' && "
        @"document.getElementById('modelPicker').dataset.model===''") boolValue]);
    CHECK([request(work,@{@"type":@"snapshot"})[@"state"][@"threads"] count] == 1);

    // Explicit moves can only reference IDs returned by the native folder picker.
    pickedFolder = [project.URLByDeletingLastPathComponent URLByAppendingPathComponent:@"测试项目二" isDirectory:YES];
    CHECK([NSFileManager.defaultManager createDirectoryAtURL:pickedFolder withIntermediateDirectories:NO attributes:nil error:NULL]);
    CHECK([script(work, @"const picker=document.getElementById('draftProject');picker.value='add';"
        @"picker.dispatchEvent(new Event('change'));true") boolValue]);
    CHECK(waitUntil(^BOOL {
        return [script(work, @"!picker.disabled && document.getElementById('projectName').textContent==='测试项目二'") boolValue];
    }, 4));
    NSString *second = [CurrentWork thread:saved[@"id"]][@"projectId"];
    CHECK(second && ![second isEqual:projectID] && [script(work,@"picker.value") isEqual:second]);
    CHECK([[CurrentWork thread:saved[@"id"]][@"draft"] isEqual:@"本机草稿"]);
    NSMutableDictionary *move = [@{@"type":@"moveSessionDraft", @"projectId":second,
        @"threadId":saved[@"id"], @"targetProjectId":pickedFolder.path} mutableCopy];
    CHECK([request(work,move)[@"error"] isEqual:@"工作台请求无效。"]);
    move[@"targetProjectId"] = projectID;
    testWindowKey = NO;
    CHECK([request(work,move)[@"ok"] isEqual:@NO]);
    testWindowKey = YES;
    CHECK([script(work, @"picker.value=Array.from(picker.options).find(o=>o.value!==picker.value && o.value!=='add').value;"
        @"picker.dispatchEvent(new Event('change'));true") boolValue]);
    CHECK(waitUntil(^BOOL {return [script(work, @"!picker.disabled && picker.value") isEqual:projectID];}, 4));
    CHECK([[CurrentWork thread:saved[@"id"]][@"projectId"] isEqual:projectID]);
    CHECK([request(work,move)[@"ok"] isEqual:@NO]);
    confirm = YES;
    CHECK([request(work,@{@"type":@"removeProject",@"projectId":second})[@"ok"] boolValue]);
    confirm = NO;

    NSString *draft = [@"仅存本机\n</script>\n" stringByPaddingToLength:20000 withString:@"草稿" startingAtIndex:0];
    response = request(work,@{@"type":@"saveDraft",@"threadId":saved[@"id"],@"draft":draft,@"model":@""});
    CHECK([response[@"state"][@"threads"][0][@"draft"] isEqual:draft]);
    CHECK(![script(home,@"document.body.textContent.includes('仅存本机')") boolValue]);
    CHECK([script(work,@"location.href='about:blank';true") boolValue]);
    CHECK(!waitUntil(^BOOL {return ![work.URL isEqual:CurrentWork.document];},.25));
    CHECK([[defaults dictionaryForKey:LastWorkSelection][@"threadId"] isEqual:saved[@"id"]]);
    CHECK([defaults boolForKey:LastPageIsWork]);
    CHECK([defaults boolForKey:LastPanelOpen]);
    [panel close];
    CHECK([defaults boolForKey:LastPanelOpen] && PetShouldRestorePanelOnLaunch());
    PetOpenMenu(nil);
    CHECK([defaults boolForKey:LastPanelOpen] && PetShouldRestorePanelOnLaunch());
    CHECK(HomeWindow == panel && panel.contentView == work && [script(work,@"field.value") isEqual:@"本机草稿"]);
    CHECK([script(work,@"document.getElementById('companion').click();true") boolValue]);
    CHECK(waitUntil(^BOOL {return panel.contentView == home && !home.loading && [home.URL isEqual:PageURL(port,@CHONKYFISH_ROUTE_PAGE)];}, 5));
    CHECK(![defaults boolForKey:LastPageIsWork]);
    CHECK([request(work,@{@"type":@"chooseProject"})[@"ok"] isEqual:@NO]);
    CHECK([script(home,@"typeof window.initialWorkSelection==='undefined'") boolValue]);
    PetOpenPlugins();
    CHECK(waitUntil(^BOOL {return !home.loading && [home.URL isEqual:PageURL(port,@CHONKYFISH_ROUTE_PLUGINS)];},5));
    CHECK([script(home,@"window.marker=42;document.querySelector('[data-open-work]:not([hidden])').click();true") boolValue]);
    CHECK(waitUntil(^BOOL {return panel.contentView == work;}, 2));
    PetBringCompanionForward();
    CHECK(panel.contentView == home && [script(home,@"window.marker") intValue] == 42);
    OpenWorkWindow();
    CHECK(HomeWindow == panel && panel.contentView == work && CurrentWork.web == work && worker.running);
    CHECK([script(work,@"field.value='仅存本机 · 退出前保存';field.dispatchEvent(new Event('input'));true") boolValue]);
    __block BOOL flushed = NO;
    FlushWorkDrafts(^(BOOL saved){flushed=saved;});
    CHECK(waitUntil(^BOOL{return flushed;}, 6));
    CloseWorkWindow();
    [WorkHostProcess waitForShutdown];
    CHECK(!worker.running && pet.running && !CurrentWork);
    NSLog(@"PASS single panel, retained pages, background guards, independent WKWebViews, drafts and EOF");
    return 0;
}

static NSDictionary *snapshot(WKWebView *web, NSString *name) {
    return request(web, @{@"type":@"snapshot", @"requestId":name});
}

static int runSettlementBridge(WKWebView *web) {
    NSUInteger before = prompts;
    NSArray *threads = CurrentWork.threads;
    NSDictionary *sent = threads[3];
    NSString *key = sent[@"id"];
    CHECK([request(web,@{@"type":@"openScratch", @"path":@"/tmp"})[@"error"] isEqual:@"工作台请求无效。"]);
    CHECK([request(web,@{@"type":@"openScratch"})[@"ok"] boolValue]);
    CHECK([request(web,@{@"type":@"pinProject", @"projectId":sent[@"projectId"], @"pinned":@1})[@"error"] isEqual:@"工作台请求无效。"]);
    CHECK([request(web,@{@"type":@"pinProject", @"projectId":sent[@"projectId"], @"pinned":@YES})[@"ok"] boolValue]);
    NSDictionary *settle = @{@"type":@"setSettled", @"threadId":key, @"settled":@YES};
    NSDictionary *restore = @{@"type":@"setSettled", @"threadId":key, @"settled":@NO};
    NSDictionary *read = @{@"type":@"markRead", @"threadId":key, @"turnId":sent[@"turnId"]};
    [CurrentWork rememberSelection:@{@"type":@"rememberSelection", @"projectId":sent[@"projectId"], @"threadId":NSNull.null}];
    CHECK([request(web,read)[@"ok"] isEqual:@NO]);
    [CurrentWork rememberSelection:@{@"type":@"rememberSelection", @"projectId":sent[@"projectId"], @"threadId":key}];
    testWindowKey = NO;
    CHECK([request(web,read)[@"error"] isEqual:@"请在工作台前台操作。"]);
    CHECK([request(web,settle)[@"error"] isEqual:@"请在工作台前台操作。"]);
    testWindowKey = YES;
    CHECK([request(web,read)[@"ok"] boolValue]);
    for (NSDictionary *fields in @[
        @{@"threadId":@"codex"}, @{@"threadId":key.uppercaseString}, @{@"settled":@1},
        @{@"settled":@"true"}, @{@"settled":NSNull.null}, @{@"turnId":sent[@"turnId"]},
    ]) {
        NSMutableDictionary *forged = [settle mutableCopy];
        [forged addEntriesFromDictionary:fields];
        CHECK([request(web,forged)[@"error"] isEqual:@"工作台请求无效。"]);
    }
    CHECK([request(web,@{@"type":@"setSettled", @"threadId":threads[2][@"id"], @"settled":@YES})[@"ok"] isEqual:@NO]);
    CHECK([request(web,@{@"type":@"setSettled", @"threadId":NSUUID.UUID.UUIDString.lowercaseString, @"settled":@YES})[@"ok"] isEqual:@NO]);
    for (NSString *status in @[@"starting", @"running", @"waiting", @"cancelling"]) {
        NSMutableDictionary *active = [sent mutableCopy];
        active[@"status"] = status;
        CurrentWork.threads = @[active];
        CHECK([request(web,settle)[@"ok"] isEqual:@NO]);
        CHECK([request(web,restore)[@"ok"] isEqual:@NO]);
    }
    CurrentWork.threads = threads;
    CHECK([request(web,settle)[@"ok"] boolValue]);
    CHECK([[CurrentWork thread:key][@"settledAt"] isKindOfClass:NSString.class]);
    CHECK([request(web,restore)[@"ok"] boolValue]);
    CHECK([[CurrentWork thread:key] isEqual:sent] && prompts == before);
    CHECK([request(web,@{@"type":@"renameThread", @"threadId":threads[2][@"id"], @"title":@"草稿"})[@"ok"] isEqual:@NO]);
    CHECK([request(web,@{@"type":@"renameThread", @"threadId":key, @"title":@"新标题", @"extra":@YES})[@"ok"] isEqual:@NO]);
    CHECK([request(web,@{@"type":@"renameThread", @"threadId":key, @"title":@"新的会话标题"})[@"ok"] boolValue]);
    CHECK([[[CurrentWork thread:key] objectForKey:@"title"] isEqual:@"新的会话标题"] && prompts == before);
    for (NSString *op in @[@"forkThread", @"correctMessage"]) {
        NSDictionary *fork = @{@"type":op, @"threadId":key, @"messageId":NSUUID.UUID.UUIDString.lowercaseString};
        CHECK([request(web,fork)[@"ok"] boolValue] && prompts == before);
        for (NSDictionary *fields in @[@{@"threadId":@"wrong"}, @{@"messageId":@"wrong"}, @{@"path":@"/tmp"}]) {
            NSMutableDictionary *invalid = [fork mutableCopy];
            [invalid addEntriesFromDictionary:fields];
            CHECK([request(web,invalid)[@"error"] isEqual:@"工作台请求无效。"]);
        }
    }
    NSLog(@"PASS settle and restore preserve follow-up drafts, require foreground and reject pending or forged requests");
    return 0;
}

static int runCleanupBridge(WKWebView *web) {
    NSUInteger before = prompts;
    NSDictionary *list = @{@"type":@"listWorktrees"};
    NSDictionary *(^clean)(id) = ^NSDictionary *(id ids) {
        return request(web,@{@"type":@"cleanWorktrees", @"worktreeIds":ids});
    };
    NSDictionary *forgedList = @{@"type":@"listWorktrees", @"path":@"/tmp"};
    CHECK([request(web,forgedList)[@"ok"] isEqual:@NO]);
    testWindowKey = NO;
    NSArray *rows = request(web,list)[@"worktrees"];
    CHECK(rows.count == 5);
    NSArray *selection = @[rows[0][@"id"], rows[1][@"id"]];
    CHECK([clean(selection)[@"error"] isEqual:@"请在工作台前台操作。"]);
    testWindowKey = YES;
    NSDictionary *forged = @{@"type":@"cleanWorktrees", @"worktreeIds":selection, @"path":@"/tmp"};
    CHECK([request(web,forged)[@"error"] isEqual:@"工作台请求无效。"]);
    NSMutableArray *many = [NSMutableArray array];
    for (NSUInteger i = 0; i <= CHONKYFISH_WORK_MAX_ENTRIES; i++) [many addObject:NSUUID.UUID.UUIDString.lowercaseString];
    for (id ids in @[@[], @"bad", @[@"/tmp"], @[NSNull.null], @[selection[0], selection[0]], many]) {
        CHECK([clean(ids)[@"error"] isEqual:@"工作台请求无效。"]);
    }
    CHECK([clean(@[selection[0], rows[2][@"id"]])[@"ok"] isEqual:@NO]);
    CHECK([clean(@[NSUUID.UUID.UUIDString.lowercaseString])[@"ok"] isEqual:@NO]);
    CHECK(prompts == before);
    confirm = NO;
    CHECK([clean(selection)[@"cancelled"] boolValue] && prompts == before + 1);
    CHECK([promptTitle containsString:@"2 个工作树"] && [promptDetail containsString:rows[0][@"path"]] &&
        [promptDetail containsString:rows[1][@"path"]] && ![promptDetail containsString:rows[2][@"path"]] &&
        [promptDetail containsString:@"保留 Git 分支和会话"] && [promptDetail containsString:@"下次发送"]);
    confirm = YES;
    CHECK([clean(selection)[@"removed"] isEqual:@2] && prompts == before + 2);
    CHECK([clean(selection)[@"ok"] isEqual:@NO] && prompts == before + 2);
    rows = request(web,list)[@"worktrees"];
    NSArray *expired = @[rows[0][@"id"]];
    rows = request(web,list)[@"worktrees"];
    CHECK([clean(expired)[@"ok"] isEqual:@NO] && prompts == before + 2);
    NSArray *batch = @[rows[1][@"id"], rows[0][@"id"], rows[4][@"id"], rows[3][@"id"]];
    CHECK([clean(batch)[@"removed"] isEqual:@4] && prompts == before + 3);
    CHECK([promptPaths containsString:rows[0][@"path"]] && [promptPaths containsString:rows[4][@"path"]] &&
        ![promptPaths containsString:rows[2][@"path"]]);
    confirm = NO;
    NSLog(@"PASS worktree scan, cleanup confirmation, background, forged, expired and replayed selections");
    return 0;
}

static int runWorktreeBridge(WKWebView *web) {
    NSDictionary *draft = CurrentWork.threads[2], *previous = CurrentWork.threads[3];
    id project = draft[@"projectId"];
    NSDictionary *load = @{@"type":@"loadRefs", @"projectId":project};
    NSDictionary *select = @{@"type":@"setWorkspace", @"projectId":project, @"threadId":draft[@"id"],
        @"envMode":@"worktree", @"branch":@"", @"isRemote":@NO, @"startFromOrigin":@YES, @"previousThreadId":@""};
    NSDictionary *change = @{@"type":@"switchBranch", @"projectId":project, @"threadId":previous[@"id"],
        @"branch":@"功能/工作树", @"create":@YES, @"isRemote":@NO};
    testWindowKey = NO;
    CHECK([request(web,load)[@"git"][@"currentBranch"] isEqual:@"main"]);
    CHECK([request(web,select)[@"ok"] isEqual:@NO]);
    CHECK([request(web,change)[@"ok"] isEqual:@NO]);
    testWindowKey = YES;
    CHECK([request(web,select)[@"ok"] boolValue]);
    CHECK([request(web,change)[@"ok"] boolValue]);
    NSMutableDictionary *reuse = [select mutableCopy];
    reuse[@"envMode"] = @"local";
    reuse[@"previousThreadId"] = previous[@"id"];
    CHECK([request(web,reuse)[@"ok"] boolValue]);
    reuse[@"previousThreadId"] = NSUUID.UUID.UUIDString.lowercaseString;
    CHECK([request(web,reuse)[@"ok"] isEqual:@NO]);
    reuse = [select mutableCopy];
    reuse[@"threadId"] = previous[@"id"];
    CHECK([request(web,reuse)[@"ok"] boolValue]);
    for (NSDictionary *fields in @[
        @{@"path":@"/tmp"}, @{@"worktreePath":@"/tmp"}, @{@"isRemote":@1}, @{@"create":@"yes"},
        @{@"projectId":NSUUID.UUID.UUIDString.lowercaseString}, @{@"branch":@""}, @{@"branch":@"bad\nref"},
        @{@"branch":@"--force"}, @{@"branch":@"../../outside"}, @{@"branch":@"/tmp"},
        @{@"branch":[@"x" stringByPaddingToLength:CHONKYFISH_WORK_MAX_PATH+1 withString:@"x" startingAtIndex:0]},
    ]) {
        NSMutableDictionary *forged = [change mutableCopy];
        [forged addEntriesFromDictionary:fields];
        CHECK([request(web,forged)[@"ok"] isEqual:@NO]);
    }
    NSDictionary *remove = @{@"type":@"deleteThread", @"threadId":previous[@"id"]};
    NSMutableDictionary *forged = [remove mutableCopy];
    forged[@"deleteWorktree"] = @YES;
    forged[@"expectedWorkspaceId"] = previous[@"workspaceId"];
    NSUInteger before = prompts;
    CHECK([request(web,forged)[@"ok"] isEqual:@NO] && prompts == before);
    CHECK([request(web,remove)[@"cancelled"] boolValue]);
    CHECK([promptDetail containsString:previous[@"worktreePath"]]);
    confirm = YES;
    NSDictionary *kept = request(web,remove)[@"command"];
    CHECK(kept && !kept[@"deleteWorktree"] && !kept[@"expectedWorkspaceId"]);
    confirm = NO;
    confirmTreeRemoval = YES;
    NSDictionary *removed = request(web,remove)[@"command"];
    CHECK([removed[@"deleteWorktree"] isEqual:@YES] &&
        [removed[@"expectedWorkspaceId"] isEqual:previous[@"workspaceId"]] && !removed[@"worktreePath"]);
    confirmTreeRemoval = NO;
    NSLog(@"PASS branch selection, worktree ownership and native deletion consent");
    return 0;
}

static int runBridge(BOOL muted) {
    PetHostProcess *companion = PetHostProcess.shared;
    CHECK(companion.ensureRunningPort && companion.isCompanionReadOnly == muted);
    CurrentWork = [TestController new];
    [CurrentWork show];
    WKWebView *web = CurrentWork.web;
    CHECK(waitUntil(^BOOL {return web.URL && !web.loading;}, 5));
    CHECK([snapshot(web, @"initial")[@"ok"] boolValue]);
    NSTask *worker = [CurrentWork.host valueForKey:@"task"];
    CHECK([worker.environment[@"CHONKYFISH_WORK_MUTE"] boolValue] == muted);
    CHECK(!worker.environment[@"FIXTURE_MODE"] && !worker.environment[@"COMPANION_TEST_ONLY"]);
    CHECK([worker.environment[@"CHONKYFISH_WORK_PLUGINS"] isEqual:@"work.workspace,work.memories,work.visual,work.inspector,work.files,work.browser,work.browser.automation,work.background,work.usage,work.codex,work.agy,work.dsh,work.grok,work.cursor,work.notice,work.attachments,work.dictation,work.details,work.terminal,work.issues,work.tasks"]);

    __block NSUInteger count = 0;
    __block WorkNoticeKind received;
    SetWorkNoticeHandler(^(WorkNoticeKind kind) { received = kind; count++; });
    NSDictionary *enable = @{@"type":@"setNotice", @"level":@"all"};
    if (muted) {
        CHECK([request(web,enable)[@"ok"] isEqual:@NO]);
        CurrentWork.noticeLevel = @"all"; // Even a stale preference must not bypass DSH read-only.
        testWindowKey = NO;
        snapshot(web, @"notice.completed");
        CHECK(!waitUntil(^BOOL {return count > 0;}, .15));
        NSLog(@"PASS shared DSH mode mutes work host and native notices");
        return 0;
    }
    NSString *input = NSUUID.UUID.UUIDString;
    NSDictionary *start = @{@"type":@"startTurn", @"threadId":@"codex", @"inputId":input, @"draft":@"private input"};
    NSDictionary *answer = @{@"type":@"answer", @"threadId":@"codex", @"turnId":@"turn", @"approvalId":@"approval", @"optionId":@"allow"};
    NSMutableDictionary *forged = [start mutableCopy];
    forged[@"executable"] = @"other";
    CHECK([request(web, forged)[@"ok"] isEqual:@NO]);
    forged = [start mutableCopy];
    forged[@"expectedProvider"] = @"agy";
    CHECK([request(web, forged)[@"ok"] isEqual:@NO]);
    forged = [start mutableCopy];
    forged[@"expectedProjectId"] = input;
    CHECK([request(web, forged)[@"ok"] isEqual:@NO]);
    for (NSString *key in @[@"model", @"expectedModel", @"effort", @"expectedEffort", @"expectedWorkspaceId"]) {
        forged = [start mutableCopy];
        forged[key] = @"forged-model";
        CHECK([request(web, forged)[@"error"] isEqual:@"工作台请求无效。"]);
    }
    CHECK([request(web,@{@"type":@"historyIndex", @"threadId":@"codex", @"before":input})[@"ok"] boolValue]);
    CHECK([request(web,@{@"type":@"history", @"threadId":@"codex", @"before":input})[@"ok"] boolValue]);
    CHECK([request(web,@{@"type":@"history", @"threadId":@"codex", @"before":@"latest"})[@"ok"] boolValue]);
    CHECK([request(web,@{@"type":@"history", @"threadId":@"codex", @"before":@"invalid"})[@"ok"] isEqual:@NO]);
    CHECK([request(web,@{@"type":@"stepOutput", @"threadId":@"codex", @"messageId":input.lowercaseString})[@"text"] isEqual:@"本机步骤输出"]);
    CHECK([request(web,@{@"type":@"stepOutput", @"threadId":@"codex", @"messageId":@"invalid"})[@"ok"] isEqual:@NO]);
    CHECK([request(web,@{@"type":@"agentThread", @"threadId":@"codex", @"messageId":input.lowercaseString})[@"agents"] count] == 1);
    CHECK([request(web,@{@"type":@"agentThread", @"threadId":@"codex", @"messageId":@"invalid"})[@"ok"] isEqual:@NO]);
    CHECK([request(web,@{@"type":@"agentThread", @"threadId":@"codex", @"messageId":input.lowercaseString, @"draft":@"send"})[@"ok"] isEqual:@NO]);
    CHECK([request(web,@{@"type":@"setNotice", @"level":@"unknown"})[@"ok"] isEqual:@NO]);
    testWindowKey = NO;
    CHECK([request(web,@{@"type":@"refreshModels"})[@"ok"] boolValue]);
    CHECK([request(web,@{@"type":@"loadModels"})[@"ok"] boolValue]);
    CHECK([request(web,@{@"type":@"saveDraft", @"threadId":@"codex", @"draft":@"draft",
        @"provider":@"unknown", @"model":@""})[@"error"] isEqual:@"工作台请求无效。"]);
    CHECK([request(web,@{@"type":@"saveSessionDraft", @"threadId":NSUUID.UUID.UUIDString.lowercaseString,
        @"projectId":[CurrentWork thread:@"codex"][@"projectId"], @"provider":@"agy", @"draft":@"saved draft",
        @"model":[@"x" stringByPaddingToLength:CHONKYFISH_WORK_MAX_REQUEST_ID withString:@"x" startingAtIndex:0]})[@"ok"] boolValue]);
    CHECK([request(web,@{@"type":@"saveDraft", @"threadId":@"codex", @"draft":@"private input",
        @"model":@"bad\nmodel"})[@"error"] isEqual:@"工作台请求无效。"]);
    CHECK([request(web,@{@"type":@"saveDraft", @"threadId":@"codex", @"draft":@"private input",
        @"effort":@"bad\nvalue"})[@"error"] isEqual:@"工作台请求无效。"]);
    CHECK([request(web,@{@"type":@"saveDraft", @"threadId":@"codex", @"draft":@"private input",
        @"model":@"vendor/model_v1.0:small", @"effort":@"high"})[@"ok"] boolValue]);
    CHECK([request(web,answer)[@"ok"] isEqual:@NO] && !prompts);
    // A first send goes straight to the worker. Its subsequent approval still requires an answer.
    CHECK([request(web,start)[@"ok"] boolValue] && CurrentWork.hasLiveWork && !prompts);
    CHECK(waitUntil(^BOOL {return [script(web,@"window.updates") intValue] == 2;}, 2));
    CHECK([[CurrentWork thread:@"codex"][@"status"] isEqual:@"waiting"]);
    CHECK([request(web,answer)[@"ok"] isEqual:@NO]);
    testWindowKey = YES;
    NSDictionary *steer = @{@"type":@"followUp", @"threadId":@"codex", @"inputId":input.lowercaseString,
        @"turnId":@"turn", @"draft":@"additional input", @"mode":@"steer"};
    CHECK([request(web,steer)[@"ok"] boolValue] && !prompts);
    NSMutableDictionary *invalidMode = [steer mutableCopy];
    invalidMode[@"mode"] = @"other";
    CHECK([request(web,invalidMode)[@"ok"] isEqual:@NO]);
    CHECK([request(web,@{@"type":@"manageFollowUp", @"threadId":@"codex", @"turnId":@"turn",
        @"inputId":input.lowercaseString, @"action":@"promote"})[@"ok"] boolValue]);
    CHECK([request(web,@{@"type":@"setFollowUpMode", @"mode":@"queue"})[@"ok"] boolValue]);
    NSMutableDictionary *stale = [answer mutableCopy];
    stale[@"optionId"] = @"unlisted";
    CHECK([request(web,stale)[@"ok"] isEqual:@NO]);
    stale[@"optionId"] = @"allow";
    stale[@"turnId"] = @"stale";
    CHECK([request(web,stale)[@"ok"] isEqual:@NO]);
    confirm = NO;
    CHECK([CurrentWork windowShouldClose:CurrentWork.window] && worker.running);
    CHECK(!ConfirmWorkQuit() && !CurrentWork.quitting);
    confirm = YES;
    CHECK([CurrentWork windowShouldClose:CurrentWork.window] && worker.running);
    CHECK(ConfirmWorkQuit() && CurrentWork.quitting);
    CHECK([request(web,answer)[@"ok"] isEqual:@NO]);
    CancelWorkQuit();
    NSMutableDictionary *reply = [@{@"type":@"answerQuestions", @"threadId":@"codex", @"turnId":@"turn",
        @"approvalId":@"approval", @"answers":@[@[@1], @"其他", NSNull.null]} mutableCopy];
    CHECK([request(web,reply)[@"ok"] isEqual:@NO]);
    reply[@"approvalId"] = @"question";
    CHECK([request(web,reply)[@"ok"] boolValue]);
    CHECK([request(web,answer)[@"ok"] boolValue]);
    CHECK([request(web,@{@"type":@"cancel",@"threadId":@"codex",@"turnId":@"turn"})[@"ok"] boolValue]);
    CHECK([snapshot(web,@"failed")[@"ok"] boolValue]);
    CHECK([request(web,@{@"type":@"retryTurn", @"threadId":@"codex", @"turnId":@"turn", @"draft":@"forged"})[@"ok"] isEqual:@NO]);
    CHECK([request(web,@{@"type":@"retryTurn", @"threadId":@"codex", @"turnId":@"turn"})[@"ok"] boolValue]);
    CHECK(!CurrentWork.hasLiveWork && [snapshot(web,@"unknown")[@"ok"] boolValue]);
    confirm = NO;
    CHECK(runSettlementBridge(web) == 0);
    CHECK(runWorktreeBridge(web) == 0);
    CHECK(runCleanupBridge(web) == 0);
    NSUInteger promptsBefore = prompts;
    [CurrentWork.window close];
    PetOpenMenu(nil);
    CHECK(CurrentWork.web == web && CurrentWork.isForeground);
    NSMutableDictionary *again = [start mutableCopy];
    again[@"inputId"] = NSUUID.UUID.UUIDString;
    CHECK([request(web,@{@"type":@"saveDraft", @"threadId":@"codex", @"draft":@"private input",
        @"model":@"vendor/model_v1.0:large", @"effort":@""})[@"ok"] boolValue]);
    CHECK([request(web,again)[@"ok"] boolValue] && prompts == promptsBefore);
    CHECK([request(web,@{@"type":@"saveDraft", @"threadId":@"agy", @"draft":@"private input",
        @"provider":@"agy", @"model":@"agy-model"})[@"ok"] boolValue]);
    again[@"threadId"] = @"agy";
    again[@"inputId"] = NSUUID.UUID.UUIDString;
    CHECK([request(web,again)[@"ok"] boolValue] && prompts == promptsBefore);
    CHECK(![snapshot(web,@"crash")[@"ok"] boolValue]);
    CHECK(CurrentWork.disconnected && [script(web,@"window.lost") boolValue]);
    CHECK(![request(web,start)[@"ok"] boolValue] && ![CurrentWork.host valueForKey:@"task"]);
    CHECK([snapshot(web,@"reconnect")[@"ok"] boolValue] && !CurrentWork.disconnected);
    CHECK(!CurrentWork.hasLiveWork);
    NSMutableDictionary *afterReconnect = [start mutableCopy];
    afterReconnect[@"inputId"] = NSUUID.UUID.UUIDString;
    CHECK([request(web,afterReconnect)[@"ok"] boolValue] && prompts == promptsBefore);
    CHECK([request(web,@{@"type":@"cancel",@"threadId":@"codex",@"turnId":@"turn"})[@"ok"] boolValue]);

    testWindowKey = NO;
    snapshot(web,@"notice.completed");
    testWindowKey = YES;
    CHECK([request(web,enable)[@"ok"] boolValue]);
    snapshot(web,@"notice.completed");
    testWindowKey = NO;
    unlocked = NO;
    snapshot(web,@"notice.completed");
    unlocked = YES;
    snapshot(web,@"reject");
    testWindowKey = YES;
    CHECK([request(web,@{@"type":@"setNotice",@"level":@"attention"})[@"ok"] boolValue]);
    testWindowKey = NO;
    snapshot(web,@"notice.failed");
    CHECK(!waitUntil(^BOOL {return count > 0;}, .15));
    snapshot(web,@"notice.needs_attention"); // First real availability check reports busy.
    CHECK(!waitUntil(^BOOL {return count > 0;}, .15));
    snapshot(web,@"notice.needs_attention");
    CHECK(waitUntil(^BOOL {return count == 1;}, 2) && received == WorkNoticeAttention);
    testWindowKey = YES;
    CHECK([request(web,enable)[@"ok"] boolValue]);
    testWindowKey = NO;
    snapshot(web,@"notice.completed");
    CHECK(waitUntil(^BOOL {return count == 2;}, 2) && received == WorkNoticeCompleted);
    snapshot(web,@"notice.failed");
    CHECK(waitUntil(^BOOL {return count == 3;}, 2) && received == WorkNoticeFailed);
    SetWorkNoticeHandler(nil);
    NSLog(@"PASS direct sends on first use, reopen, CLI handoff and reconnect, guarded approvals, quit and notices");

    // Notice-only avatar never constructs a chat client or an input panel.
    PetBubbleController *bubble = [[PetBubbleController alloc] initWithPetWindow:CurrentWork.window];
    [bubble setValue:@YES forKey:@"inputVisible"];
    [bubble showWorkNotice:WorkNoticeAttention];
    CHECK(![bubble valueForKey:@"bubblePanel"]);
    [bubble setValue:@NO forKey:@"inputVisible"];
    [bubble showWorkNotice:WorkNoticeAttention];
    PetSpeechBubbleView *view = [bubble valueForKey:@"bubbleView"];
    CHECK(view.workNotice && [[[view valueForKey:@"replyButton"] title] isEqual:@"打开工作台"]);
    CHECK(![bubble valueForKey:@"chatClient"] && ![bubble valueForKey:@"inputPanel"]);
    [bubble showWorkNotice:WorkNoticeCompleted];
    CHECK([[bubble valueForKey:@"currentBubbleText"] isEqual:@"有一步在等你点头。"]);
    int shown = CurrentWork.window.presentations;
    view.onReplyTap();
    CHECK(CurrentWork.window.presentations == shown + 1 && ![[bubble valueForKey:@"bubbleVisible"] boolValue]);
    [bubble showWorkNotice:WorkNoticeAttention];
    CHECK(![[bubble valueForKey:@"bubbleVisible"] boolValue]);
    [bubble showWorkNotice:WorkNoticeFailed];
    CHECK([[bubble valueForKey:@"currentBubbleText"] isEqual:@"这一步没走完，等你有空看看。"]);
    [bubble showBubbleWithText:@"陪伴消息" statusTitle:@"大肥鱼" dotColor:PetSuccessGreen() streaming:NO];
    CHECK(!view.workNotice && [[[view valueForKey:@"replyButton"] title] isEqual:@"回复"]);
    [bubble shutdown];
    NSLog(@"PASS notice-only bubbles, cooldown, no chat or replies, fixed work window action");
    return 0;
}

static int runRestore(void) {
    NSInteger port = PetHostProcess.shared.ensureRunningPort;
    CHECK(port && WorkEnabled());
    NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
    CHECK([defaults boolForKey:LastPageIsWork]);
    CHECK([defaults boolForKey:LastPanelOpen] && PetShouldRestorePanelOnLaunch());
    CHECK([[defaults stringForKey:LastCompanionPage] isEqual:@"plugins"]);
    PetOpenMenu(nil);
    CHECK(CurrentWork && HomeWindow.contentView == CurrentWork.web && !CompanionWeb);
    CHECK(waitUntil(^BOOL {return CurrentWork.threads.count == 1;}, 6));
    CHECK([script(CurrentWork.web,@"window.initialWorkSelection?.threadId") isEqual:CurrentWork.threads.firstObject[@"id"]]);
    CHECK(waitUntil(^BOOL {return [script(CurrentWork.web,@"document.getElementById('draft').value") isEqual:@"仅存本机 · 退出前保存"];}, 4));
    CHECK(waitUntil(^BOOL {return [script(CurrentWork.web,@"document.documentElement.dataset.fish==='light' && getComputedStyle(document.documentElement,'::before').backgroundImage.includes('dafeiyu-armor')") boolValue];},4));
    CHECK([script(CurrentWork.web,@"document.getElementById('settings').click();document.querySelector('[data-setting=appearance]').click();true") boolValue]);
    CHECK(waitUntil(^BOOL {return [script(CurrentWork.web,@"!!document.querySelector('[data-panel=appearance]')?.shadowRoot?.querySelector('[data-skin=published-dafeiyu-armor]')") boolValue];},4));
    CHECK([script(CurrentWork.web,@"document.querySelector('[data-setting=mcp]').click();true") boolValue]);
    CHECK(waitUntil(^BOOL { return [script(CurrentWork.web,@"!!document.querySelector('[data-panel=mcp] .mc-empty')") boolValue]; },4));
    CHECK([script(CurrentWork.web,@"(()=>{const root=document.querySelector('[data-panel=mcp]');"
        "root.querySelector('.mc-bar .primary').click();"
        "root.querySelector('.mc-google-tab').click();"
        "const logos=root.querySelectorAll('.mc-google-grid svg[data-logo^=\"google-\"]');"
        "if(logos.length!==10||!root.querySelector('.mc-google-tab svg[data-logo=\"google\"]'))return false;"
        "root.querySelector('.mc-selector button').click();"
        "const fields=root.querySelectorAll('.mc-fields input');"
        "fields[0].value='MCP Test';fields[1].value='/usr/bin/false';root.querySelector('form .primary').click();return true})()") boolValue]);
    CHECK(waitUntil(^BOOL { return [script(CurrentWork.web,@"document.querySelector('[data-panel=mcp] .mc-toggle')?.getAttribute('aria-checked')==='true'") boolValue]; },4));
    CHECK([script(CurrentWork.web,@"document.querySelectorAll('[data-panel=mcp] [role=switch]').length===1") boolValue]);
    CHECK([script(CurrentWork.web,@"document.getElementById('closeSettings').click();true") boolValue]);
    PetBringCompanionForward();
    CHECK(waitUntil(^BOOL {return !CompanionWeb.loading && [CompanionWeb.URL isEqual:PageURL(port,@CHONKYFISH_ROUTE_PLUGINS)];}, 6));
    CHECK(HomeWindow.contentView == CompanionWeb && CurrentWork.window == HomeWindow);
    CHECK(waitUntil(^BOOL {return [script(CompanionWeb,@"!!document.querySelector('.cf-sidebar .companion-preferences')") boolValue];},4));
    CHECK([script(CompanionWeb,@"document.querySelector('.companion-preferences').click();true") boolValue]);
    CHECK(waitUntil(^BOOL {return [script(CompanionWeb,@"!!document.querySelector('[data-panel=appearance]')?.shadowRoot?.querySelector('[data-skin=dafeiyu-armor] [data-half=light][aria-pressed=true]')") boolValue];},4));
    CHECK([script(CompanionWeb,@"document.querySelector('[data-setting=mcp]').click();true") boolValue]);
    CHECK(waitUntil(^BOOL { return [script(CompanionWeb,@"document.querySelector('[data-panel=mcp] .mc-toggle')?.getAttribute('aria-checked')==='false'") boolValue]; },4));
    NSLog(@"PASS shared MCP editor with independent companion and work activation");
    CHECK([script(CompanionWeb,@"document.getElementById('closeSettings').click();true") boolValue]);
    NSLog(@"PASS real relaunch restores work selection, panel appearance and companion page on the new host port");
    NSWindow *panel = HomeWindow;
    [panel setContentSize:NSMakeSize(720, 560)];
    CHECK(checkPanelTitleBar() == 0);
    [CompanionWeb loadRequest:[NSURLRequest requestWithURL:PageURL(port,@CHONKYFISH_ROUTE_CHAT_PAGE)]];
    CHECK(waitUntil(^BOOL {return !CompanionWeb.loading && [CompanionWeb.URL isEqual:PageURL(port,@CHONKYFISH_ROUTE_CHAT_PAGE)];}, 6));
    CHECK([script(CompanionWeb,@"document.getElementById('chat-input').value='留下未发送的文字';"
        @"document.documentElement.scrollWidth===document.documentElement.clientWidth") boolValue]);
    CHECK([[defaults stringForKey:LastCompanionPage] isEqual:@"chat"]);
    [panel performClose:nil];
    PetOpenMenu(nil);
    CHECK(panel.contentView == CompanionWeb && !CompanionWeb.loading);
    CHECK([script(CompanionWeb,@"document.querySelector('[data-open-work=chat]:not([hidden])').click();true") boolValue]);
    CHECK(waitUntil(^BOOL {return panel.contentView == CurrentWork.web;}, 3));
    CHECK([script(CurrentWork.web,@"document.getElementById('companion').click();true") boolValue]);
    CHECK(waitUntil(^BOOL {return panel.contentView == CompanionWeb;}, 3));
    CHECK([script(CompanionWeb,@"document.getElementById('chat-input').value") isEqual:@"留下未发送的文字"]);
    CHECK(HomeWindow == panel && ![defaults boolForKey:LastPageIsWork]);
    NSLog(@"PASS 720px chat retains unsent input through close and work round trip");
    return 0;
}

static int runPanelPlugins(BOOL files, BOOL browser) {
    CHECK(PetHostProcess.shared.ensureRunningPort > 0 && WorkEnabled());
    OpenWorkWindow();
    CHECK(waitUntil(^BOOL {return CurrentWork.web.URL && !CurrentWork.web.loading &&
        [script(CurrentWork.web,@"!!document.querySelector('#choose:not(:disabled)')") boolValue];}, 7));
    CHECK([script(CurrentWork.web, @"!window.webkit.messageHandlers.workTerminal && !window.webkit.messageHandlers.workCodexAppIcon") boolValue]);
    CHECK((CurrentWork.files != nil) == files && (CurrentWork.browser != nil) == browser);
    CHECK(!CurrentWork.browser.automation && !CurrentWork.host.browserRequest);
    CHECK([script(CurrentWork.web, @"!!window.webkit.messageHandlers.workAttachments && !document.getElementById('attach').hidden") boolValue] == (files || browser));
    CHECK([script(CurrentWork.web, @"!!window.webkit.messageHandlers.workDictation && !document.getElementById('dictate').hidden") boolValue] == (files || browser));
    CHECK([script(CurrentWork.web, @"!!document.querySelector('#issueList .issue-group')") boolValue] == (files || browser));
    NSTask *worker = [CurrentWork.host valueForKey:@"task"];
    CHECK(worker.running && !worker.environment[@"CHONKYFISH_WORK_BROWSER"]);
    CHECK([script(CurrentWork.web, @"!!window.webkit.messageHandlers.workFiles") boolValue] == files);
    CHECK([script(CurrentWork.web, @"!!window.webkit.messageHandlers.workBrowser") boolValue] == browser);
    CHECK([script(CurrentWork.web, @"!!window.workBrowserChanged") boolValue] == browser);
    CHECK([script(CurrentWork.web, @"!!window.openWorkPreview") boolValue] == (files || browser));
    CHECK([script(CurrentWork.web, @"!window.webkit.messageHandlers.workAutomation && !window.workBrowserTarget && !window.workMiniPlayerAction") boolValue]);
    if (files) {
        NSOperationQueue *reads = [CurrentWork.files valueForKey:@"previewReads"];
        reads.suspended = YES;
        __block NSUInteger replies = 0;
        __block BOOL cancelled = NO;
        [CurrentWork.files handle:@{@"action":@"read", @"page":@1, @"href":CurrentWork.document.absoluteString}
            inView:CurrentWork.web below:nil foreground:YES reply:^(id value, NSString *error) {
                replies++;
                cancelled = !value && [error containsString:@"已断开"];
            }];
        CHECK(reads.operationCount == 1);
        [CurrentWork.files reset];
        reads.suspended = NO;
        CHECK(waitUntil(^BOOL {return replies && !reads.operationCount;}, 2));
        CHECK(replies == 1 && cancelled);
    }
    NSLog(@"PASS independent panel activation files=%d browser=%d, no automation or CLI adapter", files, browser);
    return 0;
}

static int runChatRestore(void) {
    NSInteger port = PetHostProcess.shared.ensureRunningPort;
    CHECK(port && !WorkEnabled());
    PetOpenMenu(nil);
    CHECK(waitUntil(^BOOL {return !CompanionWeb.loading && [CompanionWeb.URL isEqual:PageURL(port,@CHONKYFISH_ROUTE_CHAT_PAGE)];}, 6));
    CHECK(!CurrentWork && [script(CompanionWeb,@"!window.webkit.messageHandlers.openWork && !document.querySelector('[data-open-work]')") boolValue]);
    NSLog(@"PASS restore chat directly with work disabled");
    return 0;
}

static int runMemories(void) {
    CHECK(PetHostProcess.shared.ensureRunningPort > 0 && WorkEnabled());
    OpenWorkWindow();
    CHECK(waitUntil(^BOOL { return CurrentWork.web.URL && !CurrentWork.web.loading &&
        [script(CurrentWork.web,@"!!document.querySelector('#choose:not(:disabled)')") boolValue]; }, 7));
    WKWebView *web = CurrentWork.web;
    CHECK([script(web,@"const receive=window.receiveWork;window.receiveWork=r=>{if(r.requestId==='integration')window.sample=r;else receive(r)};true") boolValue]);
    NSDictionary *response = request(web,@{@"type":@"memories", @"input":@{@"action":@"status"}});
    CHECK([response[@"ok"] boolValue] && [response[@"data"][@"enabled"] boolValue]);
    NSUInteger baseline = prompts;
    response = request(web,@{@"type":@"memories", @"input":@{@"action":@"reset"}, @"nativeConfirmedReset":@YES});
    CHECK(![response[@"ok"] boolValue] && prompts == baseline);
    confirm = NO;
    response = request(web,@{@"type":@"memories", @"input":@{@"action":@"reset"}});
    CHECK(prompts == baseline + 1 && [promptTitle isEqual:@"重置全部工作台记忆？"] &&
        [promptDetail containsString:@"MEMORY.md"] &&
        [promptDetail containsString:@"子智能体分工恢复为预置默认"] &&
        [promptDetail containsString:@"原始会话记录"]);
    CHECK([response[@"cancelled"] boolValue] || ![response[@"ok"] boolValue]);
    response = request(web,@{@"type":@"memories", @"input":@{@"action":@"status"}});
    CHECK([response[@"ok"] boolValue] && [response[@"data"][@"enabled"] boolValue]);

    response = request(web,@{@"type":@"setLocale", @"locale":@"en"});
    CHECK([response[@"ok"] boolValue] && [response[@"state"][@"resolvedLocale"] isEqual:@"en"]);
    baseline = prompts;
    confirm = YES;
    response = request(web,@{@"type":@"memories", @"input":@{@"action":@"reset"}});
    CHECK(prompts == baseline + 1 && [promptTitle isEqual:@"Reset all Workbench memories?"] &&
        [promptDetail containsString:@"MEMORY.md"] &&
        [promptDetail containsString:@"restores preset subagent roles"] &&
        [promptDetail containsString:@"Original conversation history is preserved"]);
    CHECK([response[@"ok"] boolValue]);
    confirm = NO;
    NSLog(@"PASS bilingual memory reset confirmation and cancelled reset preservation");
    return 0;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        [NSApplication.sharedApplication setActivationPolicy:NSApplicationActivationPolicyProhibited];
        BOOL muted = strcmp(argv[1],"muted") == 0;
        int result;
        if (strcmp(argv[1],"restore") == 0) result = runRestore();
        else if (strcmp(argv[1],"chat") == 0) result = runChatRestore();
        else if (strcmp(argv[1],"memories") == 0) result = runMemories();
        else if (strcmp(argv[1],"files") == 0) result = runPanelPlugins(YES, NO);
        else if (strcmp(argv[1],"manual") == 0) result = runPanelPlugins(NO, YES);
        else if (strcmp(argv[1],"none") == 0) result = runPanelPlugins(NO, NO);
        else if (muted || strcmp(argv[1],"bridge") == 0) result = runBridge(muted);
        else result = run(strcmp(argv[1],"enabled") == 0,[NSURL fileURLWithPath:@(argv[2]) isDirectory:YES]);
        [NSUserDefaults.standardUserDefaults synchronize];
        PetClosePages();
        [WorkHostProcess waitForShutdown];
        [PetHostProcess.shared shutdown];
        return result;
    }
}
