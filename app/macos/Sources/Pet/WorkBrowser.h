#import <WebKit/WebKit.h>

FOUNDATION_EXPORT NSRect WorkInspectorFrame(NSDictionary *message, WKWebView *parent);

// One detached WebKit document per tab. Only the trusted workbench's main
// frame can request placement or navigation; websites never get this bridge.
@interface WorkBrowser : NSObject
@property(nonatomic, readonly) NSView *floatingView;
- (instancetype)initWithWebView:(WKWebView *)parent foreground:(BOOL (^)(void))foreground;
- (void)handle:(NSDictionary *)body reply:(void (^)(id, NSString *))reply;
- (void)automate:(NSDictionary *)request reply:(void (^)(NSDictionary *))reply;
- (void)hide;
- (void)reset;
@end
