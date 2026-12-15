#import <Cocoa/Cocoa.h>

@interface WorkComposer : NSObject
@property(nonatomic, readonly) NSString *directory;
- (void)handle:(NSDictionary *)body window:(NSWindow *)window roots:(NSArray<NSString *> *)roots
         reply:(void (^)(id, NSString *))reply;
@end
