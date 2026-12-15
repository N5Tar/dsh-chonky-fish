#import <WebKit/WebKit.h>
#import <QuickLookUI/QuickLookUI.h>

// File operations and Quick Look belong to work.files. The window supplies
// only the presentation slot and validates the sender of each request.
@interface WorkFilePanel : NSObject <WKURLSchemeHandler>
- (instancetype)initWithConfiguration:(WKWebViewConfiguration *)config imageRoots:(NSArray *(^)(WKWebView *))roots;
@property(nonatomic, readonly) QLPreviewView *quickLook;
- (void)handle:(NSDictionary *)body inView:(WKWebView *)parent below:(NSView *)overlay
    foreground:(BOOL)foreground reply:(void (^)(id, NSString *))reply;
- (void)reset;
@end
