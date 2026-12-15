#import <WebKit/WebKit.h>

// Installed only on the two first-party panel documents, never a browser tab.
@interface PanelAppearance : NSObject
+ (void)configure:(WKWebViewConfiguration *)config window:(NSWindow *)window;
+ (void)installScript:(WKUserContentController *)controller;
+ (void)bind:(WKWebView *)web allows:(BOOL (^)(NSURL *url))allows;
+ (void)present:(NSWindow *)window;
@end
