// Exercise the real image codec, storage and bridge. Only the two system file sheets are simulated.
#import <WebKit/WebKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import "PetBuildConfig.h"

@interface AppearancePicker : NSObject
@property(nonatomic,copy) NSArray *allowedContentTypes;
@property(nonatomic,copy) NSString *title, *nameFieldStringValue;
@property(nonatomic) BOOL canChooseDirectories, allowsMultipleSelection;
@end

@implementation AppearancePicker
+ (instancetype)openPanel { return [self new]; }
+ (instancetype)savePanel { return [self new]; }
- (NSURL *)URL {
    if ([self.allowedContentTypes containsObject:UTTypeJSON]) {
        return [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:@"skin.json"]];
    }
    return [NSBundle.mainBundle URLForResource:@"final-strike" withExtension:@"webp" subdirectory:@CHONKYFISH_APPEARANCE_RESOURCES];
}
- (void)beginSheetModalForWindow:(NSWindow *)window completionHandler:(void (^)(NSModalResponse))completion {
    completion(NSModalResponseOK);
}
@end

#define NSOpenPanel AppearancePicker
#define NSSavePanel AppearancePicker
#import "PanelAppearance.m"
