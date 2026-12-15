#import <AppKit/AppKit.h>

@interface WorkDetails : NSObject
+ (void)handle:(NSDictionary *)body directory:(NSString *)directory reply:(void (^)(id, NSString *))reply;
@end
