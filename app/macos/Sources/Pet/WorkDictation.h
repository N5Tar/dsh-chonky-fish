#import <WebKit/WebKit.h>

@interface WorkDictation : NSObject
- (void)handle:(NSDictionary *)body web:(WKWebView *)web reply:(void (^)(id, NSString *))reply;
- (void)cancel;
@end
