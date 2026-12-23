#import "WorkComposer.h"
#import "PetBuildConfig.h"
#import "WorkPreviewFiles.h"
#import <CommonCrypto/CommonDigest.h>

// Match the canonical paths checked by WorkLinkDestination and O_NOFOLLOW_ANY.
// NSString's symlink resolver can turn /private/var back into /var.
static NSString *CanonicalDirectory(NSString *directory) {
    char resolved[PATH_MAX];
    if (realpath(directory.fileSystemRepresentation, resolved)) return @(resolved);
    if (directory.length <= 1) return directory;
    return [CanonicalDirectory(directory.stringByDeletingLastPathComponent) stringByAppendingPathComponent:directory.lastPathComponent];
}

static BOOL ValidName(NSString *name) {
    return [name isKindOfClass:NSString.class] && name.length && ![name isEqual:@"."] && ![name isEqual:@".."] &&
        [name isEqual:name.lastPathComponent] && ![name containsString:@"/"] &&
        [name rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location == NSNotFound;
}

static NSDictionary *Reference(NSString *path, BOOL folder) {
    BOOL image = [@[@"jpg", @"jpeg", @"png", @"webp", @"gif"] containsObject:path.pathExtension.lowercaseString];
    return @{@"path":path, @"kind":folder ? @"folder" : image ? @"image" : @"file"};
}

// Files from WebKit's pasteboard and drag sessions have no persistent path.
// Use private, content-addressed copies so restored drafts and sent messages
// keep referring to the same bytes. Never overwrite or remove a picked file.
static NSDictionary *ImportFile(NSString *directory, NSString *name, NSData *bytes) {
    if (!ValidName(name) || !bytes || bytes.length > CHONKYFISH_WORK_IMPORT_BYTES) return nil;
    unsigned char hash[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(bytes.bytes, (CC_LONG)bytes.length, hash);
    NSMutableString *digest = [NSMutableString string];
    for (NSUInteger i = 0; i < sizeof(hash); i++) [digest appendFormat:@"%02x", hash[i]];
    NSString *parent = [directory stringByAppendingPathComponent:digest];
    NSFileManager *fm = NSFileManager.defaultManager;
    if (![fm createDirectoryAtPath:parent withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions:@0700} error:nil] ||
        ![CanonicalDirectory(parent) isEqual:parent]) return nil;
    NSString *path = [parent stringByAppendingPathComponent:name];
    if (![bytes writeToFile:path options:NSDataWritingWithoutOverwriting error:nil]) {
        if (![[fm attributesOfItemAtPath:path error:nil][NSFileType] isEqual:NSFileTypeRegular] ||
            ![[NSData dataWithContentsOfFile:path options:NSDataReadingMappedIfSafe error:nil] isEqual:bytes]) return nil;
    } else [fm setAttributes:@{NSFilePosixPermissions:@0600} ofItemAtPath:path error:nil];
    return Reference(path, NO);
}

static NSArray *Search(NSString *root, NSString *query, BOOL skills, BOOL agy, BOOL builtinSkills, NSOperation *operation) {
    NSMutableArray *matches = [NSMutableArray array];
    NSFileManager *fm = NSFileManager.defaultManager;
    if (skills) {
        NSMutableSet *seen = [NSMutableSet set];
        NSArray *locations = agy ? @[@".agents/skills", @".gemini/antigravity/skills", @".gemini/skills"]
                                 : @[@".agents/skills", @".codex/skills"];
        for (NSString *base in @[root, NSHomeDirectory()]) {
            for (NSString *relative in locations) {
                NSString *dir = [base stringByAppendingPathComponent:relative];
                NSString *codexHome = NSProcessInfo.processInfo.environment[@"CODEX_HOME"];
                if ([base isEqual:NSHomeDirectory()] && [relative isEqual:@".codex/skills"] && codexHome.absolutePath)
                    dir = [codexHome stringByAppendingPathComponent:@"skills"];
                for (NSString *name in [fm contentsOfDirectoryAtPath:dir error:nil]) {
                    if (operation.cancelled) return @[];
                    if ([seen containsObject:name] || (query.length && ![name localizedCaseInsensitiveContainsString:query])) continue;
                    NSString *path = [[dir stringByAppendingPathComponent:name] stringByAppendingPathComponent:@"SKILL.md"];
                    if (![fm isReadableFileAtPath:path]) continue;
                    [seen addObject:name];
                    [matches addObject:@{@"path":path, @"kind":@"skill", @"label":name}];
                    if (matches.count == CHONKYFISH_WORK_SUGGESTIONS) return matches;
                }
            }
        }
        if (builtinSkills && matches.count < CHONKYFISH_WORK_SUGGESTIONS) {
            NSString *dir = [NSBundle.mainBundle.resourcePath stringByAppendingPathComponent:@CHONKYFISH_WORK_BUILTIN_SKILLS];
            for (NSString *name in [fm contentsOfDirectoryAtPath:dir error:nil]) {
                if (operation.cancelled) return @[];
                if ([seen containsObject:name] || (query.length && ![name localizedCaseInsensitiveContainsString:query])) continue;
                NSString *path = [[dir stringByAppendingPathComponent:name] stringByAppendingPathComponent:@"SKILL.md"];
                if (![fm isReadableFileAtPath:path]) continue;
                [seen addObject:name];
                [matches addObject:@{@"path":path, @"kind":@"skill", @"label":name}];
                if (matches.count == CHONKYFISH_WORK_SUGGESTIONS) break;
            }
        }
    } else {
        NSDirectoryEnumerator *items = [fm enumeratorAtPath:root];
        NSSet *excluded = [NSSet setWithArray:@[@".git", @"node_modules", @"target", @".build", @".cache", @".venv", @"__pycache__"]];
        NSUInteger count = 0;
        for (NSString *relative in items) {
            if (operation.cancelled || ++count > CHONKYFISH_WORK_SEARCH_ENTRIES) break;
            if ([excluded containsObject:relative.lastPathComponent]) { [items skipDescendants]; continue; }
            if (query.length && ![relative localizedCaseInsensitiveContainsString:query]) continue;
            NSString *type = items.fileAttributes[NSFileType];
            BOOL folder = [type isEqual:NSFileTypeDirectory];
            if (!folder && ![type isEqual:NSFileTypeRegular]) continue;
            NSString *path = [root stringByAppendingPathComponent:relative];
            if ([path rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) continue;
            NSMutableDictionary *row = [Reference(path, folder) mutableCopy];
            row[@"label"] = relative;
            [matches addObject:row];
            if (matches.count == CHONKYFISH_WORK_SUGGESTIONS) break;
        }
    }
    return matches;
}

@implementation WorkComposer {
    NSOperationQueue *_search;
}

- (instancetype)init {
    if ((self = [super init])) {
        NSString *base = [NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject.path;
        _directory = [[CanonicalDirectory(base) stringByAppendingPathComponent:NSBundle.mainBundle.bundleIdentifier
                       ?: NSProcessInfo.processInfo.processName] stringByAppendingPathComponent:@CHONKYFISH_WORK_ATTACHMENT_DIR];
        _search = [NSOperationQueue new];
        _search.maxConcurrentOperationCount = 1;
        _search.qualityOfService = NSQualityOfServiceUserInitiated;
    }
    return self;
}

- (void)handle:(NSDictionary *)body window:(NSWindow *)window roots:(NSArray<NSString *> *)roots
 builtinSkills:(BOOL)builtinSkills reply:(void (^)(id, NSString *))reply {
    NSString *action = body[@"action"];
    if ([action isEqual:@"pick"]) {
        NSOpenPanel *picker = [NSOpenPanel openPanel];
        picker.canChooseFiles = picker.canChooseDirectories = picker.allowsMultipleSelection = YES;
        picker.prompt = @"添加";
        [picker beginSheetModalForWindow:window completionHandler:^(NSModalResponse response) {
            if (response != NSModalResponseOK) { reply(@[], nil); return; }
            if (picker.URLs.count > CHONKYFISH_WORK_MAX_FILES) { reply(nil, @"所选附件太多。"); return; }
            NSMutableArray *files = [NSMutableArray array];
            for (NSURL *url in picker.URLs) {
                NSString *path = url.path;
                if (!url.fileURL || !ValidName(path.lastPathComponent) || path.length > CHONKYFISH_WORK_MAX_PATH ||
                    [path rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) {
                    reply(nil, @"文件路径无效。"); return;
                }
                [files addObject:Reference(path, url.hasDirectoryPath)];
            }
            dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
                NSMutableArray *selected = [NSMutableArray array];
                for (NSDictionary *file in files) {
                    @autoreleasepool {
                        NSString *path = file[@"path"];
                        NSString *mime;
                        NSData *data = [file[@"kind"] isEqual:@"image"] ? WorkImageData([NSURL fileURLWithPath:path], &mime) : nil;
                        // A picked image may be outside the project. Snapshot it
                        // without granting thumbnail access to its parent folder.
                        NSDictionary *copy = data ? ImportFile(self.directory, path.lastPathComponent, data) : nil;
                        [selected addObject:copy ?: file];
                    }
                }
                dispatch_async(dispatch_get_main_queue(), ^{ reply(selected, nil); });
            });
        }];
        return;
    }
    if ([action isEqual:@"import"] && ValidName(body[@"name"]) && [body[@"data"] isKindOfClass:NSString.class] &&
        [body[@"data"] length] <= ((CHONKYFISH_WORK_IMPORT_BYTES + 2) / 3) * 4) {
        NSString *dir = self.directory;
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            NSDictionary *file = ImportFile(dir, body[@"name"], [[NSData alloc] initWithBase64EncodedString:body[@"data"] options:0]);
            dispatch_async(dispatch_get_main_queue(), ^{ reply(file, file ? nil : @"无法保存附件。"); });
        });
        return;
    }
    if ([action isEqual:@"suggest"] && [body[@"query"] isKindOfClass:NSString.class] &&
        [body[@"query"] length] <= CHONKYFISH_WORK_MAX_PATH && [roots containsObject:body[@"root"]]) {
        [_search cancelAllOperations];
        // Every WK reply must resolve, even for a cancelled operation.
        NSBlockOperation *job = [NSBlockOperation new];
        __weak NSOperation *weakJob = job;
        __block NSArray *result;
        [job addExecutionBlock:^{
            result = Search(body[@"root"], body[@"query"], [body[@"trigger"] isEqual:@"$"], [body[@"provider"] isEqual:@"agy"], builtinSkills, weakJob);
        }];
        job.completionBlock = ^{ dispatch_async(dispatch_get_main_queue(), ^{ reply(result ?: @[], nil); }); };
        [_search addOperation:job];
        return;
    }
    reply(nil, @"无法访问附件或当前工作目录。");
}
@end
