#import "WorkApplicationIcon.h"
#import "PetBuildConfig.h"

NSString *WorkApplicationIcon(NSURL *url) {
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

// Resolve a typed bundle ID or a display name, never a CLI-supplied file path.
// Looking up an icon must not launch, activate, or query the app's windows.
static NSURL *ComputerApplicationURL(NSString *identifier, NSString *name) {
    NSWorkspace *workspace = NSWorkspace.sharedWorkspace;
    if (identifier) {
        if (![identifier isKindOfClass:NSString.class] || !identifier.length ||
            identifier.length > CHONKYFISH_WORK_APP_ID_LENGTH ||
            [identifier rangeOfString:@"[^A-Za-z0-9._-]" options:NSRegularExpressionSearch].location != NSNotFound) return nil;
        return [workspace URLForApplicationWithBundleIdentifier:identifier];
    }
    if (![name isKindOfClass:NSString.class] || !name.length || name.length > CHONKYFISH_WORK_APP_ID_LENGTH ||
        [name hasPrefix:@"."] || [name rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"/:\\"]].location != NSNotFound ||
        [name rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) return nil;
    for (NSRunningApplication *app in workspace.runningApplications) {
        if (app.bundleURL && app.localizedName && [app.localizedName caseInsensitiveCompare:name] == NSOrderedSame)
            return app.bundleURL;
    }
    for (NSString *root in @[@"/Applications", @"/System/Applications", @"/System/Applications/Utilities",
                              @"/System/Library/CoreServices", [NSHomeDirectory() stringByAppendingPathComponent:@"Applications"]]) {
        NSString *path = [root stringByAppendingPathComponent:[name stringByAppendingPathExtension:@"app"]];
        BOOL directory;
        if ([NSFileManager.defaultManager fileExistsAtPath:path isDirectory:&directory] && directory)
            return [NSURL fileURLWithPath:path isDirectory:YES];
    }
    return nil;
}

NSDictionary *WorkComputerApplication(NSDictionary *request) {
    NSURL *url = ComputerApplicationURL(request[@"appId"], request[@"name"]);
    if (!url.isFileURL || ![url.pathExtension.lowercaseString isEqual:@"app"]) return @{};
    NSString *name = [NSFileManager.defaultManager displayNameAtPath:url.path];
    return @{@"name":name.stringByDeletingPathExtension ?: @"", @"icon":WorkApplicationIcon(url)};
}
