#import "WorkFilePanel.h"
#import "WorkPreviewFiles.h"
#import "algorithms/WorkInspectorFrame.h"
#import "PetBuildConfig.h"

@implementation WorkFilePanel {
    NSOperationQueue *_previewReads;
    NSOperationQueue *_imageReads;
    NSMapTable<id<WKURLSchemeTask>, NSOperation *> *_imageTasks;
    NSArray *(^_imageRoots)(WKWebView *);
    NSString *(^_selectedThread)(void);
    NSMutableDictionary<NSString *, NSMutableSet<NSString *> *> *_viewedImages;
    NSUInteger _generation;
}

- (instancetype)initWithConfiguration:(WKWebViewConfiguration *)config imageRoots:(NSArray *(^)(WKWebView *))roots
    selectedThread:(NSString *(^)(void))selection {
    if ((self = [super init])) {
        _imageRoots = [roots copy];
        _selectedThread = [selection copy];
        _viewedImages = [NSMutableDictionary dictionary];
        _imageReads = [NSOperationQueue new];
        _imageReads.maxConcurrentOperationCount = 1;
        _imageTasks = [NSMapTable strongToStrongObjectsMapTable];
        [config setURLSchemeHandler:self forURLScheme:@CHONKYFISH_WORK_IMAGE_SCHEME];
        _previewReads = [NSOperationQueue new];
        _previewReads.maxConcurrentOperationCount = 2;
    }
    return self;
}

// Only the host's typed, completed reads grant a single out-of-checkout
// path. A normal Markdown URL cannot opt into this namespace. Older pages
// and child transcripts can arrive separately from the current snapshot.
- (void)recordMessages:(NSArray *)messages thread:(NSString *)thread {
    for (NSDictionary *message in messages) {
        NSString *path = message[@"viewedImagePath"];
        if (![path isKindOfClass:NSString.class] || ![path hasPrefix:@"/"] || path.length > CHONKYFISH_WORK_MAX_PATH ||
            ![message[@"role"] isEqual:@"step"] || ![message[@"status"] isEqual:@"completed"]) continue;
        if (!_viewedImages[thread]) _viewedImages[thread] = [NSMutableSet set];
        [_viewedImages[thread] addObject:path];
    }
}

- (void)recordThreads:(NSArray *)threads {
    NSMutableSet *removed = [NSMutableSet setWithArray:_viewedImages.allKeys];
    for (NSDictionary *thread in threads) {
        [removed removeObject:thread[@"id"]];
        [self recordMessages:thread[@"messages"] thread:thread[@"id"]];
    }
    [_viewedImages removeObjectsForKeys:removed.allObjects];
}

- (void)reset {
    [_viewedImages removeAllObjects];
    ++_generation;
    [_previewReads cancelAllOperations];
    [_imageReads cancelAllOperations];
    NSArray *pending = _imageTasks.keyEnumerator.allObjects;
    [_imageTasks removeAllObjects];
    for (id<WKURLSchemeTask> task in pending) {
        [task didFailWithError:[NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorCancelled userInfo:nil]];
    }
    [self closeQuickLook];
}

- (void)webView:(WKWebView *)webView startURLSchemeTask:(id<WKURLSchemeTask>)task {
    NSURL *url = task.request.URL;
    NSArray *roots = _imageRoots(webView);
    BOOL viewed = [url.host isEqual:@"viewed"];
    NSString *thread = viewed ? _selectedThread() : nil;
    if (!roots || ![task.request.HTTPMethod isEqual:@"GET"] ||
        (viewed && (url.port || url.user || url.password || url.query || url.fragment ||
                    !thread || !url.path.length || ![_viewedImages[thread] containsObject:url.path]))) {
        [task didFailWithError:[NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorNoPermissionsToReadFile userInfo:nil]];
        return;
    }
    NSOperation *operation = [NSBlockOperation blockOperationWithBlock:^{
        NSURL *file = nil;
        if (viewed) {
            // /tmp and /var are system aliases on macOS. Leave all other
            // components to O_NOFOLLOW_ANY, even for a previously read file.
            NSString *path = url.path;
            if ([path hasPrefix:@"/tmp/"] || [path hasPrefix:@"/var/"]) path = [@"/private" stringByAppendingString:path];
            if (![path.pathComponents containsObject:@".."]) file = [NSURL fileURLWithPath:path isDirectory:NO];
        } else file = WorkLinkDestination(url.absoluteString, roots, YES);
        NSString *mime = nil;
        NSData *data = file ? WorkPreviewImageData(file, &mime) : nil;
        dispatch_async(dispatch_get_main_queue(), ^{
            if (![self->_imageTasks objectForKey:task]) return;
            [self->_imageTasks removeObjectForKey:task];
            if (!data || ![self->_imageRoots(webView) isEqual:roots] ||
                (viewed && (![thread isEqual:self->_selectedThread()] || ![self->_viewedImages[thread] containsObject:url.path]))) {
                [task didFailWithError:[NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorCannotOpenFile userInfo:nil]];
                return;
            }
            [task didReceiveResponse:[[NSURLResponse alloc] initWithURL:url MIMEType:mime
                expectedContentLength:data.length textEncodingName:nil]];
            [task didReceiveData:data];
            [task didFinish];
        });
    }];
    [_imageTasks setObject:operation forKey:task];
    [_imageReads addOperation:operation];
}

- (void)webView:(WKWebView *)webView stopURLSchemeTask:(id<WKURLSchemeTask>)task {
    [[_imageTasks objectForKey:task] cancel];
    [_imageTasks removeObjectForKey:task];
}

- (void)closeQuickLook {
    [_quickLook removeFromSuperview];
    [_quickLook close];
    _quickLook = nil;
}

- (void)handle:(NSDictionary *)body inView:(WKWebView *)parent below:(NSView *)overlay
    foreground:(BOOL)foreground reply:(void (^)(id, NSString *))reply {
    NSString *action = body[@"action"];
    if ([action isEqual:@"hideQuickLook"]) {
        [self closeQuickLook];
        reply(@YES, nil);
        return;
    }
    if ([action isEqual:@"quickLook"]) {
        NSURL *file = WorkPreviewURL(body[@"href"]);
        NSRect frame = WorkInspectorFrame(body, parent);
        if (!file || NSIsEmptyRect(frame)) { reply(nil, @"暂时无法快速查看文件"); return; }
        if (!_quickLook || ![_quickLook.previewItem.previewItemURL isEqual:file]) {
            [self closeQuickLook];
            _quickLook = [[QLPreviewView alloc] initWithFrame:frame style:QLPreviewViewStyleCompact];
            _quickLook.autostarts = NO;
            _quickLook.shouldCloseWithWindow = NO;
            [parent addSubview:_quickLook positioned:overlay ? NSWindowBelow : NSWindowAbove relativeTo:overlay];
            _quickLook.previewItem = (id<QLPreviewItem>)file;
        }
        _quickLook.frame = frame;
        reply(@YES, nil);
        return;
    }
    if ([action isEqual:@"chooseFile"] && foreground) {
        NSOpenPanel *picker = [NSOpenPanel openPanel];
        picker.canChooseFiles = YES;
        picker.canChooseDirectories = YES;
        picker.showsHiddenFiles = YES;
        picker.prompt = @"查看";
        reply([picker runModal] == NSModalResponseOK ? picker.URL.absoluteString : @"", nil);
        return;
    }
    BOOL directory = [action isEqual:@"list"];
    if (!directory && ![action isEqual:@"read"]) {
        reply(nil, @"未知的文件操作");
        return;
    }
    NSString *href = body[@"href"];
    NSNumber *page = body[@"page"];
    if (![href isKindOfClass:NSString.class] || href.length > CHONKYFISH_WORK_BROWSER_MAX_URL ||
        ![page isKindOfClass:NSNumber.class] || page.integerValue < 1 ||
        _previewReads.operationCount >= CHONKYFISH_WORK_MAX_ENTRIES) {
        reply(nil, @"无法打开文件。");
        return;
    }
    NSUInteger generation = _generation;
    __block NSDictionary *result;
    NSBlockOperation *operation = [NSBlockOperation blockOperationWithBlock:^{
        result = WorkReadPreview(href, directory, page.integerValue);
    }];
    // A queued operation cancelled by reset never runs its execution block.
    // WebKit still needs exactly one reply to settle the original request.
    operation.completionBlock = ^{
        [NSOperationQueue.mainQueue addOperationWithBlock:^{
            if (self->_generation != generation) {
                reply(nil, @"工作台已断开。");
            } else if ([result[@"kind"] isEqual:@"unsupported"]) reply(@{@"kind":@"quicklook"}, nil);
            else reply(result, nil);
        }];
    };
    [_previewReads addOperation:operation];
}
@end
