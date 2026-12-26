#import <WebKit/WebKit.h>

NS_ASSUME_NONNULL_BEGIN

// Shared startup welcome & loading curtain coordinator for the two first-party panel documents.
@interface PanelWelcome : NSObject
+ (BOOL)isEnabled;
+ (BOOL)isFirstLaunch;
+ (BOOL)shouldOpenOnLaunch;
+ (NSString *)preferredSurface;
+ (void)recordSurface:(NSString *)surface;
+ (void)showPreStageOnLaunch:(NSWindow *)window;
+ (void)clearPreStageForWindow:(nullable NSWindow *)window;
+ (void)configure:(WKWebViewConfiguration *)config onChooseWork:(dispatch_block_t)openWork;
+ (void)installScript:(WKUserContentController *)controller;
+ (void)bind:(WKWebView *)web surface:(NSString *)surface allows:(BOOL (^)(NSURL * _Nullable url))allows;
+ (void)detach:(WKUserContentController *)controller;
@end

NS_ASSUME_NONNULL_END
