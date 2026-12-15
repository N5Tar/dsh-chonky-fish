#import <WebKit/WebKit.h>

@interface WorkTerminal : NSObject
- (void)handle:(NSDictionary *)body web:(WKWebView *)web directory:(NSString *)directory
         reply:(void (^)(id, NSString *))reply;
- (void)reset;
@end
