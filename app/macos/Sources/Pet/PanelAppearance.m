#import "PanelAppearance.h"
#import "PetBuildConfig.h"
#import "PetHostProcess.h"
#import <ImageIO/ImageIO.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <fcntl.h>
#import <sys/stat.h>
#import <unistd.h>

typedef void (^AppearanceReply)(id, NSString *);
typedef BOOL (^PageCheck)(NSURL *);
static NSString *const Channel = @"fishAppearance";

static WKContentWorld *World(void) { return [WKContentWorld worldWithName:Channel]; }
static NSFileManager *Files(void) { return NSFileManager.defaultManager; }
static NSString *Assets(void) {
    return [NSBundle.mainBundle.resourcePath stringByAppendingPathComponent:@CHONKYFISH_APPEARANCE_RESOURCES];
}
static NSString *Home(void) {
    NSString *home = NSProcessInfo.processInfo.environment[@"HOME"] ?: NSHomeDirectory();
    return [home stringByAppendingPathComponent:@CHONKYFISH_APPEARANCE_DIR];
}
static NSString *StateFile(void) { return [Home() stringByAppendingPathComponent:@CHONKYFISH_APPEARANCE_STATE]; }
static NSString *Images(void) { return [Home() stringByAppendingPathComponent:@CHONKYFISH_APPEARANCE_IMAGES]; }
static NSString *Library(void) { return [Home() stringByAppendingPathComponent:@CHONKYFISH_APPEARANCE_THEMES]; }
static BOOL Active(void) { return [PetHostProcess.shared isPluginActive:@CHONKYFISH_PLUGIN_APPEARANCE]; }

static NSData *ReadFile(NSString *path, NSUInteger limit) {
    if (!path.length) return nil;
    int fd = open(path.fileSystemRepresentation, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK);
    if (fd < 0) return nil;
    struct stat stat;
    NSData *result = nil;
    if (!fstat(fd,&stat) && S_ISREG(stat.st_mode) && stat.st_size > 0 && stat.st_size <= limit) {
        NSFileHandle *handle = [[NSFileHandle alloc] initWithFileDescriptor:fd closeOnDealloc:NO];
        result = [handle readDataUpToLength:stat.st_size + 1 error:nil];
        if (result.length != stat.st_size) result = nil;
    }
    close(fd);
    return result;
}
static NSDictionary *ReadObject(NSString *path, NSUInteger limit) {
    NSData *data = ReadFile(path, limit);
    id json = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
    return [json isKindOfClass:NSDictionary.class] ? json : nil;
}
static BOOL IsKey(id key) {
    return [key isKindOfClass:NSString.class] && [key length] && [key length] <= 96 &&
        [key rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"abcdefghijklmnopqrstuvwxyz0123456789-_"].invertedSet].location == NSNotFound;
}
static BOOL LocalID(NSString *key) {
    return IsKey(key) && [key isEqual:[[NSUUID alloc] initWithUUIDString:key].UUIDString.lowercaseString];
}
static NSString *ImagePath(NSString *key) {
    if (!IsKey(key)) return nil;
    if (LocalID(key)) return [Images() stringByAppendingPathComponent:key];
    BOOL published = [key hasPrefix:@"published-"];
    NSString *base = published ? Library() : Assets();
    NSString *filename = published ? [key substringFromIndex:@"published-".length] : key;
    return [[base stringByAppendingPathComponent:filename] stringByAppendingPathExtension:@"webp"];
}
static NSString *ImageType(NSData *data) {
    if (!data.length || data.length > CHONKYFISH_APPEARANCE_BYTES) return nil;
    CGImageSourceRef src = CGImageSourceCreateWithData((__bridge CFDataRef)data,NULL);
    if (!src) return nil;
    NSDictionary *info = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(src,0,NULL));
    NSString *type = (__bridge NSString *)CGImageSourceGetType(src);
    NSString *mime = type ? @{@"public.jpeg":@"image/jpeg", @"public.png":@"image/png", @"org.webmproject.webp":@"image/webp"}[type] : nil;
    double pixels = [info[(__bridge NSString *)kCGImagePropertyPixelWidth] doubleValue] *
                    [info[(__bridge NSString *)kCGImagePropertyPixelHeight] doubleValue];
    BOOL valid = pixels > 0 && pixels <= CHONKYFISH_APPEARANCE_PIXELS && CGImageSourceGetCount(src)==1;
    CFRelease(src);
    return valid ? mime : nil;
}
static BOOL CanDecodeImage(NSData *data) {
    CGImageSourceRef src = CGImageSourceCreateWithData((__bridge CFDataRef)data,NULL);
    if (!src) return NO;
    NSDictionary *options = @{(__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways:@YES,
        (__bridge NSString *)kCGImageSourceCreateThumbnailWithTransform:@YES,
        (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize:@CHONKYFISH_APPEARANCE_THUMB};
    CGImageRef preview = CGImageSourceCreateThumbnailAtIndex(src,0,(__bridge CFDictionaryRef)options);
    CFRelease(src);
    if (!preview) return NO;
    CGImageRelease(preview);
    return YES;
}
static NSString *ImportImage(NSData *data) {
    if (!ImageType(data) || !CanDecodeImage(data)) return nil;
    if (![Files() createDirectoryAtPath:Images() withIntermediateDirectories:YES
        attributes:@{NSFilePosixPermissions:@0700} error:nil]) return nil;
    NSString *key = NSUUID.UUID.UUIDString.lowercaseString;
    return [data writeToFile:ImagePath(key) options:NSDataWritingWithoutOverwriting error:nil] ? key : nil;
}
static NSDictionary *Published(void) {
    NSMutableDictionary *result = [NSMutableDictionary dictionary];
    NSArray *names = [[Files() contentsOfDirectoryAtPath:Library() error:nil] sortedArrayUsingSelector:@selector(compare:)];
    for (NSString *name in names) {
        if (result.count >= CHONKYFISH_APPEARANCE_LIMIT) break;
        NSString *key = name.stringByDeletingPathExtension;
        if (![name.pathExtension isEqual:@"json"] || !IsKey(key)) continue;
        NSString *path = [Library() stringByAppendingPathComponent:name];
        NSDictionary *item = ReadObject(path,CHONKYFISH_APPEARANCE_STATE_BYTES);
        if (![item[@"id"] isEqual:key]) continue;
        NSString *asset = [@"published-" stringByAppendingString:key];
        if (![Files() fileExistsAtPath:ImagePath(asset)]) continue;
        result[asset] = item;
    }
    return result;
}

static NSMutableSet *ReferencedImages(NSDictionary *state) {
    NSMutableSet *keys = [NSMutableSet set];
    if (LocalID(state[@"wallpaper"])) [keys addObject:state[@"wallpaper"]];
    for (id theme in [state[@"custom"] isKindOfClass:NSArray.class] ? state[@"custom"] : @[]) {
        if ([theme isKindOfClass:NSDictionary.class] && LocalID(theme[@"asset"])) [keys addObject:theme[@"asset"]];
    }
    return keys;
}

@interface PanelAppearance () <WKScriptMessageHandlerWithReply,WKURLSchemeHandler>
@property(nonatomic,strong) NSMapTable<WKWebView *,id> *pages;
@property(nonatomic,strong) NSHashTable *requests;
@property(nonatomic,weak) NSWindow *panel;
@property(nonatomic,copy) NSDictionary *state;
@property(nonatomic,copy) NSString *source;
@property(nonatomic) BOOL picking;
@property(nonatomic,strong) NSMutableSet *imports;
@end

@implementation PanelAppearance
+ (PanelAppearance *)shared {
    static PanelAppearance *instance;
    static dispatch_once_t once;
    dispatch_once(&once,^{
        instance = [PanelAppearance new];
        instance.pages = [NSMapTable weakToStrongObjectsMapTable];
        instance.imports = [NSMutableSet set];
        instance.requests = [NSHashTable weakObjectsHashTable];
        instance.state = ReadObject(StateFile(), CHONKYFISH_APPEARANCE_STATE_BYTES) ?: @{};
        instance.source = [NSString stringWithContentsOfFile:[Assets() stringByAppendingPathComponent:@CHONKYFISH_APPEARANCE_SCRIPT]
            encoding:NSUTF8StringEncoding error:nil];
    });
    return instance;
}

- (NSNumber *)inset {
    return @(MAX(0, round(NSHeight(self.panel.contentView.bounds) - NSMaxY(self.panel.contentLayoutRect))));
}
- (void)updateInset:(NSNotification *)notification {
    WKWebView *web = (WKWebView *)self.panel.contentView;
    PageCheck check = [self.pages objectForKey:web];
    if (!check || !check(web.URL)) return;
    [web callAsyncJavaScript:@"globalThis.fishSetInset?.(topInset)" arguments:@{@"topInset":self.inset}
        inFrame:nil inContentWorld:World() completionHandler:nil];
}
- (NSDictionary *)snapshot {
    return @{@"state":self.state,@"published":Published(),@"top":self.inset};
}

+ (void)configure:(WKWebViewConfiguration *)config window:(NSWindow *)window {
    if (!Active()) return;
    PanelAppearance *host = self.shared;
    if (!host.source.length) return;
    if (host.panel != window) {
        NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
        for (NSNotificationName name in @[NSWindowDidEnterFullScreenNotification, NSWindowDidExitFullScreenNotification]) {
            [center removeObserver:host name:name object:host.panel];
            [center addObserver:host selector:@selector(updateInset:) name:name object:window];
        }
        host.panel = window;
    }
    window.styleMask |= NSWindowStyleMaskFullSizeContentView;
    [config setURLSchemeHandler:host forURLScheme:@CHONKYFISH_APPEARANCE_SCHEME];
    [config.userContentController addScriptMessageHandlerWithReply:host contentWorld:World() name:Channel];
}

+ (void)installScript:(WKUserContentController *)controller {
    if (!Active() || !self.shared.source.length) return;
    WKUserScript *script = [[WKUserScript alloc] initWithSource:self.shared.source injectionTime:WKUserScriptInjectionTimeAtDocumentStart
        forMainFrameOnly:YES inContentWorld:World()];
    [controller addUserScript:script];
}

+ (void)bind:(WKWebView *)web allows:(PageCheck)allows {
    if (!Active() || !self.shared.source.length) return;
    [self.shared.pages setObject:[allows copy] forKey:web];
}
- (void)update:(WKWebView *)web snapshot:(NSDictionary *)snapshot {
    PageCheck check = [self.pages objectForKey:web];
    if (!check || !check(web.URL)) return;
    [web callAsyncJavaScript:@"globalThis.fishApplyAppearance?.(change)" arguments:@{@"change":snapshot}
        inFrame:nil inContentWorld:World() completionHandler:nil];
}
+ (void)present:(NSWindow *)window {
    if (!Active() || ![window.contentView isKindOfClass:WKWebView.class]) return;
    PanelAppearance *host = self.shared;
    [host update:(WKWebView *)window.contentView snapshot:host.snapshot];
}

// Only the private content world on a registered top-level document can request
// a picker. No path from page JS is ever used for a file read or write.
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message
                 replyHandler:(AppearanceReply)reply {
    WKWebView *web = message.webView;
    PageCheck check = [self.pages objectForKey:web];
    NSDictionary *body = message.body;
    if (!Active() || !check || !message.frameInfo.isMainFrame || !check(message.frameInfo.request.URL) ||
        ![body isKindOfClass:NSDictionary.class] || ![body[@"action"] isKindOfClass:NSString.class]) {
        reply(nil,@"外观插件不可用。"); return;
    }
    NSString *action = body[@"action"];
    if ([action isEqual:@"load"]) { reply(self.snapshot,nil); return; }
    if (web != self.panel.contentView || ![web.URL isEqual:message.frameInfo.request.URL]) {
        reply(nil,@"请在当前面板中操作。"); return;
    }
    if ([action isEqual:@"chrome"]) {
        self.panel.appearance = [body[@"system"] isEqual:@YES] ? nil : [NSAppearance appearanceNamed:[body[@"dark"] isEqual:@YES] ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
        reply(self.inset,nil);
        return;
    }
    if (!self.panel.keyWindow || self.picking) { reply(nil,@"请先返回大肥鱼窗口。"); return; }
    if ([action isEqual:@"save"] && [body[@"state"] isKindOfClass:NSDictionary.class]) {
        NSDictionary *state = body[@"state"];
        NSData *bytes = [NSJSONSerialization dataWithJSONObject:state options:0 error:nil];
        if (!bytes.length || bytes.length > CHONKYFISH_APPEARANCE_STATE_BYTES ||
            ![Files() createDirectoryAtPath:Home() withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions:@0700} error:nil] ||
            ![bytes writeToFile:StateFile() options:NSDataWritingAtomic error:nil]) {
            reply(nil,@"无法保存外观设置。"); return;
        }
        NSMutableSet *previous = ReferencedImages(self.state);
        self.state = state;
        NSDictionary *snapshot = self.snapshot;
        for (WKWebView *page in self.pages) if (page != web) [self update:page snapshot:snapshot];
        [self removeUnused:previous];
        reply(@YES,nil);
        return;
    }
    if ([action isEqual:@"finish"]) { [self removeUnused:self.imports]; reply(@YES,nil); return; }
    if ([action isEqual:@"export"]) { [self exportTheme:body reply:reply]; return; }
    if ([action isEqual:@"pick"] || [action isEqual:@"import"]) {
        [self pick:[action isEqual:@"import"] reply:reply]; return;
    }
    reply(nil,@"未识别的外观操作。");
}
- (void)removeUnused:(NSMutableSet *)candidates {
    [candidates minusSet:ReferencedImages(self.state)];
    for (NSString *key in candidates) {
        if (LocalID(key)) [Files() removeItemAtPath:ImagePath(key) error:nil];
    }
    [candidates removeAllObjects];
}
- (void)pick:(BOOL)theme reply:(AppearanceReply)reply {
    NSOpenPanel *picker = [NSOpenPanel openPanel];
    picker.allowedContentTypes = theme ? @[UTTypeJSON] : @[UTTypePNG,UTTypeJPEG,UTTypeWebP];
    picker.canChooseDirectories = NO;
    picker.allowsMultipleSelection = NO;
    picker.title = theme ? @"导入主题" : @"选择背景图片";
    self.picking = YES;
    [picker beginSheetModalForWindow:self.panel completionHandler:^(NSModalResponse result) {
        if (result != NSModalResponseOK) { self.picking = NO; reply(@NO,nil); return; }
        NSString *path = picker.URL.path;
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0),^{
            id response = nil;
            if (theme) {
                NSMutableDictionary *item = [ReadObject(path,CHONKYFISH_APPEARANCE_BYTES*2) mutableCopy];
                NSString *image = item[@"image"];
                [item removeObjectForKey:@"image"];
                [item removeObjectForKey:@"css"];
                [item removeObjectForKey:@"asset"];
                NSData *json = item ? [NSJSONSerialization dataWithJSONObject:item options:0 error:nil] : nil;
                if (json.length && json.length <= CHONKYFISH_APPEARANCE_STATE_BYTES) {
                    if (!image) response = item;
                    else if ([image isKindOfClass:NSString.class]) {
                        NSString *key = ImportImage([[NSData alloc] initWithBase64EncodedString:image options:0]);
                        if (key) { item[@"asset"] = key; response = item; }
                    }
                }
            } else response = ImportImage(ReadFile(path,CHONKYFISH_APPEARANCE_BYTES));
            dispatch_async(dispatch_get_main_queue(),^{
                self.picking = NO;
                NSString *key = theme ? response[@"asset"] : response;
                if (LocalID(key)) [self.imports addObject:key];
                reply(response,response ? nil : theme ? @"主题文件格式或内嵌图片无效。" : @"请选择 16 MB 以内、6400 万像素以内的静态 PNG、JPEG 或 WebP 图片。");
            });
        });
    }];
}
- (void)exportTheme:(NSDictionary *)body reply:(AppearanceReply)reply {
    if (![body[@"theme"] isKindOfClass:NSDictionary.class]) { reply(nil,@"主题数据无效。"); return; }
    NSSavePanel *picker = [NSSavePanel savePanel];
    picker.allowedContentTypes = @[UTTypeJSON];
    picker.nameFieldStringValue = @"ChonkyFish.json";
    self.picking = YES;
    [picker beginSheetModalForWindow:self.panel completionHandler:^(NSModalResponse result) {
        if (result != NSModalResponseOK) { self.picking = NO; reply(@NO,nil); return; }
        NSString *path = picker.URL.path;
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0),^{
            NSMutableDictionary *item = [body[@"theme"] mutableCopy];
            NSString *key = item[@"asset"];
            [item removeObjectForKey:@"asset"];
            NSData *image = key ? ReadFile(ImagePath(key),CHONKYFISH_APPEARANCE_BYTES) : nil;
            if (image) item[@"image"] = [image base64EncodedStringWithOptions:0];
            NSData *data = [NSJSONSerialization dataWithJSONObject:item options:NSJSONWritingPrettyPrinted error:nil];
            BOOL saved = (!key || ImageType(image)) && [data writeToFile:path options:NSDataWritingAtomic error:nil];
            dispatch_async(dispatch_get_main_queue(),^{
                self.picking = NO;
                reply(saved ? @YES : nil,saved ? nil : @"导出失败，请检查背景图片与保存位置。");
            });
        });
    }];
}

- (void)webView:(WKWebView *)webView startURLSchemeTask:(id<WKURLSchemeTask>)task {
    NSURL *url = task.request.URL;
    NSString *key = url.lastPathComponent;
    PageCheck check = [self.pages objectForKey:webView];
    if (!Active() || !check || !check(webView.URL) || ![url.host isEqual:@"image"] || !IsKey(key)) {
        [task didFailWithError:[NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorNoPermissionsToReadFile userInfo:nil]];
        return;
    }
    [self.requests addObject:task];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0),^{
        NSData *data = ReadFile(ImagePath(key),CHONKYFISH_APPEARANCE_BYTES);
        NSString *mime = ImageType(data);
        dispatch_async(dispatch_get_main_queue(),^{
            if (![self.requests containsObject:task]) return;
            [self.requests removeObject:task];
            if (mime && data) {
                [task didReceiveResponse:[[NSURLResponse alloc] initWithURL:url MIMEType:mime expectedContentLength:data.length textEncodingName:nil]];
                [task didReceiveData:data];
                [task didFinish];
            } else [task didFailWithError:[NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorCannotDecodeContentData userInfo:nil]];
        });
    });
}
- (void)webView:(WKWebView *)webView stopURLSchemeTask:(id<WKURLSchemeTask>)task { [self.requests removeObject:task]; }
@end
