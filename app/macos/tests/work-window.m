#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import "PetSpeechBubbleView.h"

// Use the real two page controllers without activating the desktop or showing native dialogs.
static BOOL testWindowKey = YES;
@interface SilentWindow : NSWindow
@property(nonatomic) int presentations;
@end
@implementation SilentWindow
- (BOOL)isKeyWindow { return testWindowKey; }
- (void)makeKeyAndOrderFront:(id)sender { self.presentations++; }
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

static NSURL *openedLink, *revealedPath;
@interface TestWorkspace : NSObject
@end
@implementation TestWorkspace
+ (instancetype)sharedWorkspace { return [self new]; }
- (BOOL)openURL:(NSURL *)url { openedLink = url; return YES; }
- (void)activateFileViewerSelectingURLs:(NSArray<NSURL *> *)urls { revealedPath = urls.firstObject; }
@end

#define NSAlert TestAlert
#define NSOpenPanel TestPicker
#define NSWindow SilentWindow
#define NSApp ((NSApplication *)nil)
#import "PetMenu.m"
#define NSWorkspace TestWorkspace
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

static int checkWorkLinks(WKWebView *web, NSURL *project) {
    CHECK(CurrentWork.visuals && [script(web,@"!!window.webkit.messageHandlers.workVisual") boolValue]);
    CHECK(CurrentWork.browser && [script(web,@"['workFiles','workBrowser','workAutomation','workDictation','workAttachments','workDetails'].every(k=>!!window.webkit.messageHandlers[k])") boolValue]);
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
    [web callAsyncJavaScript:@"window.webkit.messageHandlers.workLink.postMessage({href,external:false,line:2})"
        arguments:@{@"href":source.absoluteString} inFrame:nil inContentWorld:WKContentWorld.defaultClientWorld completionHandler:nil];
    CHECK(waitUntil(^BOOL { return [script(web,@"document.querySelector('#inspector .is-selected[data-line]')?.textContent==='console.log(n)'") boolValue]; }, 4));
    CHECK([script(web,@"document.getElementById('showFiles').click(); true") boolValue]);
    CHECK(waitUntil(^BOOL { return [script(web,@"!!document.querySelector('#inspector .file-tree-row button[title$=\"example.js\"]')") boolValue]; }, 4));
    CHECK([script(web,@"document.querySelector('#inspector .file-tree-row button[title$=\"example.js\"]').click();true") boolValue]);
    CHECK(waitUntil(^BOOL { return [script(web,@"!!document.querySelector('#inspector .preview-source')") boolValue]; }, 4));
    CHECK([script(web,@"document.querySelectorAll('#inspector .tab-picker optgroup:first-child option').length===3") boolValue]);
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
    CHECK(imageLoads(web, inside));
    CHECK(!imageLoads(web, link) && !imageLoads(web, outside) && !imageLoads(web, wrong));
    // A checkout is a separate allowed root only for the selected live binding.
    NSArray *original = CurrentWork.threads;
    NSMutableDictionary *thread = [original.firstObject mutableCopy];
    NSURL *checkout = [project.URLByDeletingLastPathComponent URLByAppendingPathComponent:@"fish-test" isDirectory:YES];
    CHECK([NSFileManager.defaultManager createDirectoryAtURL:checkout withIntermediateDirectories:NO attributes:nil error:NULL]);
    NSURL *image = [checkout URLByAppendingPathComponent:@"sample.png"];
    CHECK([png writeToURL:image atomically:YES]);
    thread[@"worktreePath"] = checkout.path;
    thread[@"worktreeCleaned"] = thread[@"worktreeUnavailable"] = @NO;
    CurrentWork.threads = @[thread];
    CHECK(imageLoads(web, image));
    thread[@"worktreeCleaned"] = @YES;
    CHECK(!WorkLinkDestination(image.absoluteString, CurrentWork.workLinkRoots, NO));
    CurrentWork.threads = original;
    NSFileHandle *handle = [NSFileHandle fileHandleForWritingToURL:image error:NULL];
    CHECK([handle truncateAtOffset:CHONKYFISH_WORK_MAX_IMAGE_BYTES + 1 error:NULL]);
    [handle closeAndReturnError:NULL];
    NSString *mime = nil;
    CHECK(!WorkImageData(image, &mime));
    NSLog(@"PASS isolated Markdown links, project-only local images, symlink and format checks");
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
        OpenWorkWindow();
        CHECK(!CurrentWork);
        NSLog(@"PASS disabled plugin has no window, button or bridge");
        return 0;
    }
    CHECK(!CurrentWork);
    NSWindow *panel = HomeWindow;
    PetOpenPlugins();
    CHECK(waitUntil(^BOOL {return !home.loading && [home.URL isEqual:PageURL(port,@CHONKYFISH_ROUTE_PLUGINS)];},5));
    CHECK([[defaults stringForKey:LastCompanionPage] isEqual:@"plugins"]);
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
    CHECK(![script(work,@"!!window.webkit.messageHandlers.desktopPlugins || !!window.webkit.messageHandlers.openWork") boolValue]);
    CHECK(waitUntil(^BOOL {return [script(work,@"!!document.querySelector('#choose:not(:disabled)')") boolValue];},5));
    NSTask *worker = [CurrentWork.host valueForKey:@"task"];
    NSTask *pet = [companion valueForKey:@"task"];
    CHECK(worker.running && pet.running && worker.processIdentifier != pet.processIdentifier);
    CHECK(worker.standardInput != pet.standardInput && worker.standardOutput != pet.standardOutput);
    CHECK(!worker.environment[@"COMPANION_TEST_ONLY"] && [worker.environment[@"PATH"] isEqual:@"/usr/bin:/bin"]);
    CHECK([worker.environment[@"CODEX_HOME"] isEqual:[worker.environment[@"HOME"] stringByAppendingPathComponent:@"custom-codex"]]);
    CHECK([worker.environment[@"CHONKYFISH_WORK_PLUGINS"] isEqual:@"work.workspace,work.visual,work.inspector,work.files,work.browser,work.browser.automation,work.attachments,work.dictation,work.details"]);
    CHECK([worker.environment[@"CHONKYFISH_WORK_BROWSER"] hasSuffix:@"/" CHONKYFISH_WORK_BROWSER_TOOL]);
    CHECK([worker.environment[@"CHONKYFISH_WORK_VISUAL"] hasSuffix:@"/" CHONKYFISH_WORK_VISUAL_TOOL]);
    CHECK(!worker.environment[@"CHONKYFISH_WORK_MUTE"] && !companion.isCompanionReadOnly);
    CHECK([script(work,@"const receive=window.receiveWork;window.receiveWork=r=>{if(r.requestId==='integration')window.sample=r;else receive(r)};true") boolValue]);

    NSDictionary *response = request(work,@{@"type":@"openProject", @"path":project.path});
    CHECK([response[@"ok"] isEqual:@NO]);
    response = request(work,@{@"type":@"chooseProject", @"path":project.path});
    CHECK([response[@"ok"] isEqual:@NO]);
    response = request(work,@{@"type":@"refreshModels", @"provider":@"codex"});
    CHECK([response[@"error"] isEqual:@"工作台请求无效。"]);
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
    CHECK(checkWorkLinks(work, project) == 0);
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
    [panel close];
    PetOpenMenu(nil);
    CHECK(HomeWindow == panel && panel.contentView == work && [script(work,@"field.value") isEqual:@"本机草稿"]);
    CHECK([script(work,@"document.getElementById('companion').click();true") boolValue]);
    CHECK(waitUntil(^BOOL {return panel.contentView == home;}, 2));
    CHECK(![defaults boolForKey:LastPageIsWork] && !home.loading);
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
    NSDictionary *settle = @{@"type":@"setSettled", @"threadId":key, @"settled":@YES};
    NSDictionary *restore = @{@"type":@"setSettled", @"threadId":key, @"settled":@NO};
    testWindowKey = NO;
    CHECK([request(web,settle)[@"error"] isEqual:@"请在工作台前台操作。"]);
    testWindowKey = YES;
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
    for (NSString *status in @[@"starting", @"running", @"waiting", @"cancelling", @"unknown"]) {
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
    CHECK([request(web,reuse)[@"ok"] isEqual:@NO]);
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
    CHECK([worker.environment[@"CHONKYFISH_WORK_PLUGINS"] isEqual:@"work.workspace,work.visual,work.inspector,work.files,work.browser,work.browser.automation,work.codex,work.agy,work.notice,work.attachments,work.dictation,work.details"]);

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
    NSDictionary *resolve = @{@"type":@"resolveUnknown", @"threadId":@"codex", @"turnId":@"turn"};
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
    CHECK([request(web,start)[@"ok"] isEqual:@NO]);
    CHECK([request(web,answer)[@"ok"] isEqual:@NO] && !prompts);
    testWindowKey = YES;
    // A first send goes straight to the worker. Its subsequent approval still requires an answer.
    CHECK([request(web,start)[@"ok"] boolValue] && CurrentWork.hasLiveWork && !prompts);
    CHECK(waitUntil(^BOOL {return [script(web,@"window.updates") intValue] == 2;}, 2));
    CHECK([[CurrentWork thread:@"codex"][@"status"] isEqual:@"waiting"]);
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
    CHECK(![CurrentWork windowShouldClose:CurrentWork.window]);
    CHECK(!ConfirmWorkQuit() && !CurrentWork.quitting);
    confirm = YES;
    CHECK([CurrentWork windowShouldClose:CurrentWork.window] && worker.running);
    CHECK(ConfirmWorkQuit() && CurrentWork.quitting);
    CHECK([request(web,answer)[@"ok"] isEqual:@NO]);
    CancelWorkQuit();
    CHECK([request(web,answer)[@"ok"] boolValue]);
    CHECK([request(web,@{@"type":@"cancel",@"threadId":@"codex",@"turnId":@"turn"})[@"ok"] boolValue]);
    CHECK(!CurrentWork.hasLiveWork && [snapshot(web,@"unknown")[@"ok"] boolValue]);
    confirm = NO;
    CHECK([request(web,resolve)[@"cancelled"] boolValue]);
    confirm = YES;
    CHECK([request(web,resolve)[@"ok"] boolValue]);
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
    CHECK([[defaults stringForKey:LastCompanionPage] isEqual:@"plugins"]);
    PetOpenMenu(nil);
    CHECK(CurrentWork && HomeWindow.contentView == CurrentWork.web && !CompanionWeb);
    CHECK(waitUntil(^BOOL {return CurrentWork.threads.count == 1;}, 6));
    CHECK([script(CurrentWork.web,@"window.initialWorkSelection?.threadId") isEqual:CurrentWork.threads.firstObject[@"id"]]);
    CHECK(waitUntil(^BOOL {return [script(CurrentWork.web,@"document.getElementById('draft').value") isEqual:@"仅存本机 · 退出前保存"];}, 4));
    PetBringCompanionForward();
    CHECK(waitUntil(^BOOL {return !CompanionWeb.loading && [CompanionWeb.URL isEqual:PageURL(port,@CHONKYFISH_ROUTE_PLUGINS)];}, 6));
    CHECK(HomeWindow.contentView == CompanionWeb && CurrentWork.window == HomeWindow);
    NSLog(@"PASS real relaunch restores work selection and companion page on the new host port");
    NSWindow *panel = HomeWindow;
    [panel setContentSize:NSMakeSize(720, 560)];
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
    CHECK((CurrentWork.files != nil) == files && (CurrentWork.browser != nil) == browser);
    CHECK(!CurrentWork.browser.automation && !CurrentWork.host.browserRequest);
    CHECK([script(CurrentWork.web, @"!!window.webkit.messageHandlers.workAttachments && !document.getElementById('attach').hidden") boolValue] == (files || browser));
    CHECK([script(CurrentWork.web, @"!!window.webkit.messageHandlers.workDictation && !document.getElementById('dictate').hidden") boolValue] == (files || browser));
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

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        [NSApplication.sharedApplication setActivationPolicy:NSApplicationActivationPolicyProhibited];
        BOOL muted = strcmp(argv[1],"muted") == 0;
        int result;
        if (strcmp(argv[1],"restore") == 0) result = runRestore();
        else if (strcmp(argv[1],"chat") == 0) result = runChatRestore();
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
