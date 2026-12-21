#import <WebKit/WebKit.h>

// One detached WebKit document per tab. Only the trusted workbench's main
// frame can request placement or navigation; websites never get this bridge.
@interface WorkBrowser : NSObject
@property(nonatomic, readonly) NSView *floatingView;
@property(nonatomic, readonly) BOOL automation;
- (instancetype)initWithWebView:(WKWebView *)parent automation:(BOOL)automation foreground:(BOOL (^)(void))foreground;
+ (BOOL)requiresAutomation:(NSDictionary *)body;
- (void)handle:(NSDictionary *)body reply:(void (^)(id, NSString *))reply;
- (void)automate:(NSDictionary *)request reply:(void (^)(NSDictionary *))reply;
- (void)cancelAutomation:(NSString *)identifier;
- (void)hide;
- (void)beginReload;
- (void)reset;
@end
