#import <Cocoa/Cocoa.h>

@interface WorkComposer : NSObject
@property(nonatomic, readonly) NSString *directory;
- (void)handle:(NSDictionary *)body window:(NSWindow *)window roots:(NSArray<NSString *> *)roots
  builtinSkills:(BOOL)builtinSkills reply:(void (^)(id, NSString *))reply;
@end
