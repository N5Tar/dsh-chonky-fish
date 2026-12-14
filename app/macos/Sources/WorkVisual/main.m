// One offline render in a disposable WebKit process. The HTML has no native bridge,
// project URL or network access. Only the caller chooses input and output paths.
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <fcntl.h>
#import <sys/stat.h>
#import <unistd.h>

static void fail(NSString *message) __attribute__((noreturn));
static void fail(NSString *message) {
    fprintf(stderr, "%s\n", message.UTF8String);
    exit(1);
}

static NSData *sourceBytes(NSString *path) {
    int fd = STDIN_FILENO;
    if (![path isEqual:@"-"]) {
        if (![path hasPrefix:@"/"]) fail(@"请传入绝对路径或用 - 读取标准输入。");
        if (![@[@"html", @"htm"] containsObject:path.pathExtension.lowercaseString])
            fail(@"请选择 .html 或 .htm 文件。");
        fd = open(path.fileSystemRepresentation, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK);
        struct stat info;
        if (fd < 0 || fstat(fd, &info) || !S_ISREG(info.st_mode)) fail(@"无法读取 HTML 文件。");
    }
    NSMutableData *bytes = [NSMutableData data];
    char buf[8192];
    for (;;) {
        ssize_t n = read(fd, buf, sizeof(buf));
        if (n == 0) break;
        if (n < 0) fail(@"读取 HTML 失败。");
        if (bytes.length + n > CHONKYFISH_VISUAL_MAX_BYTES) fail(@"HTML 文件过大。");
        [bytes appendBytes:buf length:n];
    }
    close(fd);
    return bytes;
}

static int directoryFD(NSString *path, BOOL session) {
    if (![path hasPrefix:@"/"]) fail(@"请传入绝对路径。");
    // Only an explicit screenshot destination can name an alias such as /tmp.
    int fd = open(path.fileSystemRepresentation, O_DIRECTORY | O_CLOEXEC | (session ? O_NOFOLLOW : 0));
    struct stat info;
    if (fd < 0 || fstat(fd, &info) || (session && (info.st_uid != getuid() || (info.st_mode & 077))))
        fail(@"请使用当前工作会话的私有目录。");
    return fd;
}

static void save(int dir, NSString *name, NSData *data) {
    int fd = openat(dir, name.fileSystemRepresentation, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
    if (fd < 0) fail(@"输出文件已存在或无法创建。");
    const char *p = data.bytes;
    size_t left = data.length;
    while (left) {
        ssize_t count = write(fd, p, left);
        if (count <= 0) break;
        p += count;
        left -= count;
    }
    if (close(fd) || left) {
        unlinkat(dir, name.fileSystemRepresentation, 0);
        fail(@"保存文件失败。");
    }
}

// No frames, redirects or new windows, even for links, form submits and meta refresh.
@interface PreviewNavigation : NSObject <WKNavigationDelegate>
@property BOOL started;
@property BOOL ready;
@end
@implementation PreviewNavigation
- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action
        decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    BOOL allow = !_started && action.targetFrame.isMainFrame && [action.request.URL.absoluteString isEqual:@CHONKYFISH_VISUAL_ORIGIN];
    if (allow) _started = YES;
    decide(allow ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
    // A same-task redirect can cancel the initial didFinishNavigation callback.
    if (!allow && action.targetFrame.isMainFrame) fail(@"页面尝试跳转，已停止预览。");
}
- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation { _ready = YES; }
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView { fail(@"预览进程意外退出。"); }
@end

static void waitUntil(BOOL (^ready)(void)) {
    while (!ready()) [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.01]];
}

// Cache only bounded strings, never serialize objects passed to console by the page.
static NSString *captureScript(void) {
    return [NSString stringWithFormat:
        @"(()=>{const items=[], max=%d, length=%d;"
        "for(const name of ['RTCPeerConnection','webkitRTCPeerConnection'])"
        "Object.defineProperty(window,name,{value:undefined,configurable:false});"
        // Offscreen WebKit suspends paint callbacks. Run the chart's setup frames on a timer.
        "window.requestAnimationFrame=fn=>setTimeout(()=>fn(performance.now()),16);"
        "window.cancelAnimationFrame=clearTimeout;"
        "const add=(level,...args)=>{if(items.length>=max)return;"
        "let text=''; for(const value of args){if(text.length>=length)break;"
        "try{text+=(text?' ':'')+String(value).slice(0,length)}catch{}}"
        "items.push({level,text:text.slice(0,length).replace(/[\\uD800-\\uDBFF]$/,'')})};"
        "Object.defineProperty(window,'__fishLogs',{value:items.slice.bind(items)});"
        "for(const level of ['log','info','warn','error','debug'])console[level]=(...args)=>add(level,...args);"
        "addEventListener('error',e=>add('error',e.message||'Resource unavailable'),true);"
        "addEventListener('unhandledrejection',e=>add('error',e.reason));"
        "addEventListener('securitypolicyviolation',e=>add('error','Blocked',e.violatedDirective));"
        "})()", CHONKYFISH_VISUAL_MESSAGES, CHONKYFISH_VISUAL_CHARS];
}

static NSData *capture(WKWebView *web, NSSize size) {
    web.frame = (NSRect){ NSZeroPoint, size };
    WKSnapshotConfiguration *options = [WKSnapshotConfiguration new];
    options.rect = web.bounds;
    __block NSData *png;
    [web takeSnapshotWithConfiguration:options completionHandler:^(NSImage *image, NSError *error) {
        if (!image || error) fail(@"无法截取预览。");
        // A Retina snapshot is two backing pixels per CSS pixel. Output the requested CSS dimensions.
        NSBitmapImageRep *pixels = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL
            pixelsWide:size.width pixelsHigh:size.height bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES
            isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
        [NSGraphicsContext saveGraphicsState];
        NSGraphicsContext.currentContext = [NSGraphicsContext graphicsContextWithBitmapImageRep:pixels];
        [image drawInRect:(NSRect){ NSZeroPoint, size }];
        [NSGraphicsContext restoreGraphicsState];
        png = [pixels representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        if (!png) fail(@"无法编码预览。");
    }];
    waitUntil(^BOOL{ return png != nil; });
    return png;
}

static NSData *preview(NSString *html, NSUInteger width, NSString *appearance, NSMutableDictionary *result) {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
    BOOL dark = [appearance isEqual:@"dark"];
    NSApp.appearance = [NSAppearance appearanceNamed:dark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    [config.userContentController addUserScript:[[WKUserScript alloc] initWithSource:captureScript()
        injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:NO]];
    WKWebView *web = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, width, CHONKYFISH_VISUAL_HEIGHT) configuration:config];
    PreviewNavigation *navigation = [PreviewNavigation new];
    web.navigationDelegate = navigation;
    NSString *prefix = [NSString stringWithFormat:
        @"<!doctype html><html data-theme='%@'><meta charset=utf-8><meta name=referrer content=no-referrer>"
        "<meta http-equiv='Content-Security-Policy' content=\"default-src 'none';base-uri 'none';form-action 'none';"
        "script-src 'unsafe-inline';style-src 'unsafe-inline';img-src data: blob:;font-src data:;media-src data: blob:;"
        "worker-src 'none';frame-src 'none';connect-src 'none';object-src 'none'\">"
        "<meta http-equiv='x-dns-prefetch-control' content='off'><meta name=viewport content='width=device-width,initial-scale=1'>"
        "<style>%@</style>", appearance, @CHONKYFISH_VISUAL_THEME];
    // This synthetic base has no scheme handler. Unlike about:blank, it permits detailed inline script errors.
    [web loadHTMLString:[prefix stringByAppendingString:html] baseURL:[NSURL URLWithString:@CHONKYFISH_VISUAL_ORIGIN]];
    waitUntil(^BOOL{ return navigation.ready; });

    // Match T3's measurement after fonts have settled, including pages shorter than the viewport.
    __block NSDictionary *metrics;
    [web callAsyncJavaScript:@"await document.fonts.ready; await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));"
        "const root=document.documentElement;"
        "return {height:Math.ceil(root.scrollHeight>root.clientHeight?root.scrollHeight:root.getBoundingClientRect().height),"
        "messages:window.__fishLogs()};" arguments:@{} inFrame:nil inContentWorld:WKContentWorld.pageWorld
        completionHandler:^(id value, NSError *error) {
            if (error || ![value isKindOfClass:NSDictionary.class] ||
                ![value[@"height"] isKindOfClass:NSNumber.class] || ![value[@"messages"] isKindOfClass:NSArray.class])
                fail(@"无法测量页面。");
            metrics = value;
        }];
    waitUntil(^BOOL{ return metrics != nil; });
    NSUInteger height = [metrics[@"height"] unsignedIntegerValue];
    NSUInteger captured = MIN(CHONKYFISH_VISUAL_MAX_CAPTURE_HEIGHT, MAX(1, height));
    [result addEntriesFromDictionary:@{@"width": @(width), @"contentHeight": @(height), @"capturedHeight": @(captured),
        @"consoleMessages": metrics[@"messages"] ?: @[]}];
    return capture(web, NSMakeSize(width, captured));
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, CHONKYFISH_VISUAL_TIMEOUT_MS * (int64_t)NSEC_PER_MSEC),
                       dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            fputs("页面渲染超时。\n", stderr);
            _exit(1);
        });
        if (argc < 3 || (argc - 3) % 2 || (strcmp(argv[1],"preview") && strcmp(argv[1],"render")))
            fail(@"FishVisual preview|render /path/to/page.html|- [--width 728] [--appearance light|dark] [--screenshot /path/to/new.png]");
        BOOL render = !strcmp(argv[1], "render");
        NSInteger width = CHONKYFISH_VISUAL_WIDTH;
        NSString *appearance = @"light", *screenshot;
        for (int i = 3; i < argc; i += 2) {
            NSString *value = @(argv[i+1]);
            if (!strcmp(argv[i], "--width")) {
                NSScanner *scanner = [NSScanner scannerWithString:value];
                if (![scanner scanInteger:&width] || !scanner.atEnd || width < CHONKYFISH_VISUAL_MIN_WIDTH ||
                    width > CHONKYFISH_VISUAL_MAX_WIDTH) fail(@"无效的预览宽度。");
            } else if (!strcmp(argv[i], "--appearance") && ([value isEqual:@"light"] || [value isEqual:@"dark"])) {
                appearance = value;
            } else if (!strcmp(argv[i], "--screenshot") && [value hasPrefix:@"/"] && [value.pathExtension.lowercaseString isEqual:@"png"]) {
                screenshot = value;
            } else fail(@"无效的预览参数。");
        }
        NSString *session = NSProcessInfo.processInfo.environment[@"CHONKYFISH_VISUAL_DIR"];
        if (!session.length && render) fail(@"当前没有可发布的工作会话。");
        int directory = directoryFD(session.length ? session : NSTemporaryDirectory(), session.length > 0);
        NSString *uuid = NSUUID.UUID.UUIDString.lowercaseString;
        NSString *png = [uuid stringByAppendingPathExtension:@"png"];
        NSString *output = screenshot ?: [(session.length ? session : NSTemporaryDirectory()) stringByAppendingPathComponent:png];
        int pngDir = screenshot ? directoryFD(output.stringByDeletingLastPathComponent, NO) : directory;
        NSString *source = @(argv[2]);
        NSData *bytes = sourceBytes(source);
        NSString *html = [[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding];
        if (![html stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length ||
            [html containsString:@"\0"])
            fail(@"请提供 UTF-8 编码的 HTML。");
        // Only explicit inline input may be a fragment. Match the same file
        // boundary as T3 so an unrelated text file isn't published by mistake.
        if (![source isEqual:@"-"] && [html rangeOfString:@"^\\s*<(?:!doctype\\s+html|html)[\\s>]"
            options:NSRegularExpressionSearch | NSCaseInsensitiveSearch].location == NSNotFound)
            fail(@"文件必须以 <!doctype html> 或 <html> 开头。");
        NSMutableDictionary *result = [@{@"screenshot":output} mutableCopy];
        save(pngDir, output.lastPathComponent, preview(html, width, appearance, result));
        if (render) {
            // The host imports only complete UUID.html files. A cancelled or failed write stays private.
            NSString *temporary = [uuid stringByAppendingPathExtension:@"partial"];
            NSString *final = [uuid stringByAppendingPathExtension:@"html"];
            save(directory, temporary, bytes);
            if (renameatx_np(directory, temporary.fileSystemRepresentation, directory,
                            final.fileSystemRepresentation, RENAME_EXCL)) {
                unlinkat(directory, temporary.fileSystemRepresentation, 0);
                fail(@"发布预览失败。");
            }
            result[@"published"] = @YES;
        }
        NSData *json = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
        if (!json) fail(@"无法生成预览结果。");
        fwrite(json.bytes, 1, json.length, stdout);
        puts("");
        return 0;
    }
}
