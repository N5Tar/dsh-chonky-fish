#import "WorkDetails.h"

static NSString *const PreferenceKey = @"WorkThreadDetails";
static NSArray *Applications(void) {
    return @[
        @[@"com.todesktop.230313mzl4w4u92", @"Cursor"], @[@"com.microsoft.VSCode", @"VS Code"],
        @[@"com.microsoft.VSCodeInsiders", @"VS Code Insiders"], @[@"dev.zed.Zed", @"Zed"],
        @[@"com.exafunction.windsurf", @"Windsurf"], @[@"com.google.antigravity", @"Antigravity"],
        @[@"com.jetbrains.intellij", @"IntelliJ IDEA"], @[@"com.jetbrains.WebStorm", @"WebStorm"],
        @[@"com.jetbrains.pycharm", @"PyCharm"], @[@"com.jetbrains.goland", @"GoLand"],
        @[@"com.jetbrains.rustrover", @"RustRover"], @[@"com.apple.dt.Xcode", @"Xcode"],
        @[@"com.sublimetext.4", @"Sublime Text"], @[@"com.googlecode.iterm2", @"iTerm2"],
        @[@"com.mitchellh.ghostty", @"Ghostty"], @[@"dev.warp.Warp-Stable", @"Warp"],
        @[@"com.apple.Terminal", @"终端"], @[@"com.apple.finder", @"访达"]
    ];
}

static BOOL KnownApplication(NSString *identifier) {
    for (NSArray *pair in Applications()) if ([pair.firstObject isEqual:identifier]) return YES;
    return NO;
}

static NSString *EditorIcon(NSURL *url) {
    NSImage *icon = [NSWorkspace.sharedWorkspace iconForFile:url.path];
    NSBitmapImageRep *image = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:40 pixelsHigh:40
        bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
    [NSGraphicsContext saveGraphicsState];
    NSGraphicsContext.currentContext = [NSGraphicsContext graphicsContextWithBitmapImageRep:image];
    [icon drawInRect:NSMakeRect(0,0,40,40)];
    [NSGraphicsContext restoreGraphicsState];
    NSData *data = [image representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    return [@"data:image/png;base64," stringByAppendingString:[data base64EncodedStringWithOptions:0] ?: @""];
}

@implementation WorkDetails
+ (void)handle:(NSDictionary *)body directory:(NSString *)directory reply:(void (^)(id, NSString *))reply {
    NSString *action = body[@"action"];
    NSWorkspace *workspace = NSWorkspace.sharedWorkspace;
    NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
    NSMutableDictionary *settings = [[defaults dictionaryForKey:PreferenceKey] mutableCopy] ?: [NSMutableDictionary dictionary];
    if ([action isEqual:@"settings"]) {
        NSMutableArray *apps = [NSMutableArray array];
        for (NSArray *pair in Applications()) {
            NSURL *url = [workspace URLForApplicationWithBundleIdentifier:pair.firstObject];
            if (url) [apps addObject:@{@"id":pair.firstObject, @"label":pair.lastObject, @"icon":EditorIcon(url)}];
        }
        reply(@{@"editors":apps, @"settings":settings},nil);
        return;
    }
    if ([action isEqual:@"save"]) {
        NSString *key = body[@"key"];
        id value = body[@"value"];
        BOOL valid = NO;
        if ([key isEqual:@"hidden"] && [value isKindOfClass:NSArray.class] && [value count] <= 20) {
            valid = YES;
            for (id item in value) if (![item isKindOfClass:NSString.class] || [item length]>48) valid = NO;
        } else if ([key isEqual:@"preferred"]) {
            valid = KnownApplication(value);
        } else if ([key isKindOfClass:NSString.class] && [[NSUUID alloc] initWithUUIDString:key] && [value isKindOfClass:NSNumber.class]) {
            valid = YES;
            if (![value boolValue]) value = nil;
        }
        if (valid) {
            settings[key] = value;
            [defaults setObject:settings forKey:PreferenceKey];
            reply(@YES,nil);
            return;
        }
    }
    if ([action isEqual:@"external"] && [body[@"url"] isKindOfClass:NSString.class]) {
        NSURL *url = [NSURL URLWithString:body[@"url"]];
        if (url.host.length && [@[@"http", @"https"] containsObject:url.scheme.lowercaseString] && [workspace openURL:url]) {
            reply(@YES,nil);
            return;
        }
    }
    if ([action isEqual:@"openEditor"] && [directory isKindOfClass:NSString.class] && [directory isEqual:body[@"cwd"]] &&
        KnownApplication(body[@"id"])) {
        NSURL *app = [workspace URLForApplicationWithBundleIdentifier:body[@"id"]];
        NSURL *folder = [NSURL fileURLWithPath:directory isDirectory:YES];
        if (app) {
            [workspace openURLs:@[folder] withApplicationAtURL:app configuration:NSWorkspaceOpenConfiguration.configuration
                completionHandler:^(NSRunningApplication *running, NSError *error) {
                    dispatch_async(dispatch_get_main_queue(), ^{ reply(running ? @YES : nil, error.localizedDescription); });
                }];
            return;
        }
    }
    reply(nil,@"无法打开所选应用或当前工作目录已变化。");
}
@end
