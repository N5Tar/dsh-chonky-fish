#import <WebKit/WebKit.h>

// Each frame consumes a single in-memory document. Never map URLs to user files.
@interface WorkVisualStore : NSObject <WKURLSchemeHandler, WKScriptMessageHandlerWithReply>
- (instancetype)initWithDocument:(NSURL *)document configuration:(WKWebViewConfiguration *)configuration;
- (BOOL)allowsFrame:(WKNavigationAction *)action;
- (void)reset;
@end
