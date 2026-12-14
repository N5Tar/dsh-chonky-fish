#import "WorkVisualStore.h"
#import "PetBuildConfig.h"
#import <Cocoa/Cocoa.h>

@implementation WorkVisualStore {
    NSURL *_document;
    NSMutableDictionary<NSString *, NSData *> *_pending;
}

- (instancetype)initWithDocument:(NSURL *)document configuration:(WKWebViewConfiguration *)configuration {
    if ((self = [super init])) {
        _document = document;
        _pending = [NSMutableDictionary dictionary];
        [configuration setURLSchemeHandler:self forURLScheme:@CHONKYFISH_WORK_VISUAL_SCHEME];
        [configuration.userContentController addScriptMessageHandlerWithReply:self
            contentWorld:WKContentWorld.pageWorld name:@"workVisual"];
    }
    return self;
}

- (void)reset { [_pending removeAllObjects]; }

- (BOOL)allowsFrame:(WKNavigationAction *)action {
    return action.targetFrame && !action.targetFrame.isMainFrame &&
        [action.request.HTTPMethod isEqual:@"GET"] && _pending[action.request.URL.absoluteString] != nil;
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message
                 replyHandler:(void (^)(id, NSString *))reply {
    WKWebView *web = message.webView;
    NSDictionary *body = message.body;
    if (!message.frameInfo.isMainFrame || ![message.frameInfo.request.URL isEqual:_document] ||
        ![web.URL isEqual:_document] || ![body isKindOfClass:NSDictionary.class]) {
        reply(nil, @"仅限工作台主页面");
        return;
    }
    NSString *action = body[@"action"];
    if ([action isEqual:@"discard"] && [body[@"url"] isKindOfClass:NSString.class]) {
        [_pending removeObjectForKey:body[@"url"]];
        reply(@YES, nil);
        return;
    }
    NSString *html = body[@"html"];
    if (![html isKindOfClass:NSString.class] || !html.length ||
        [html lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > CHONKYFISH_VISUAL_MAX_BYTES) {
        reply(nil, @"页面为空或超出预览大小限制");
        return;
    }
    if ([action isEqual:@"prepare"] && _pending.count < CHONKYFISH_WORK_MAX_ENTRIES) {
        // Separate from the workbench policy. No network, child documents,
        // form submission, local file/image scheme, external JS or popups.
        NSString *prefix = @"<!doctype html><html data-theme=light><meta charset=utf-8><meta name=referrer content=no-referrer>"
            "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'; "
            "style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; "
            "worker-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; "
            "base-uri 'none'\"><meta http-equiv=x-dns-prefetch-control content=off>";
        NSString *url = [NSString stringWithFormat:@"%s://%@/", CHONKYFISH_WORK_VISUAL_SCHEME,
                         NSUUID.UUID.UUIDString.lowercaseString];
        _pending[url] = [[[prefix stringByAppendingString:@CHONKYFISH_VISUAL_HEAD] stringByAppendingString:html]
                         dataUsingEncoding:NSUTF8StringEncoding];
        reply(url, nil);
        return;
    }
    if ([action isEqual:@"save"] && web.window.isKeyWindow && !web.window.attachedSheet &&
        [body[@"title"] isKindOfClass:NSString.class]) {
        NSSavePanel *panel = [NSSavePanel savePanel];
        NSString *title = [body[@"title"] lastPathComponent];
        if (!title.length || title.length > CHONKYFISH_WORK_MAX_PATH || [title hasPrefix:@"."] ||
            [title rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) title = @"工作台图表";
        panel.nameFieldStringValue = [title.pathExtension.lowercaseString isEqual:@"html"] ? title :
            [title stringByAppendingPathExtension:@"html"];
        panel.message = @"保存原始 HTML。用浏览器打开时，页面脚本将在工作台沙箱外运行。";
        [panel beginSheetModalForWindow:web.window completionHandler:^(NSModalResponse result) {
            BOOL saved = result == NSModalResponseOK && [panel.URL.pathExtension.lowercaseString isEqual:@"html"] &&
                [html writeToURL:panel.URL atomically:YES encoding:NSUTF8StringEncoding error:nil];
            reply(@(saved), nil);
        }];
        return;
    }
    reply(nil, @"操作不可用");
}

- (void)webView:(WKWebView *)webView startURLSchemeTask:(id<WKURLSchemeTask>)task {
    NSURL *url = task.request.URL;
    NSData *data = _pending[url.absoluteString];
    [_pending removeObjectForKey:url.absoluteString];
    if (!data || ![webView.URL isEqual:_document] || ![task.request.HTTPMethod isEqual:@"GET"]) {
        [task didFailWithError:[NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorResourceUnavailable userInfo:nil]];
        return;
    }
    [task didReceiveResponse:[[NSURLResponse alloc] initWithURL:url MIMEType:@"text/html"
        expectedContentLength:data.length textEncodingName:@"utf-8"]];
    [task didReceiveData:data];
    [task didFinish];
}

- (void)webView:(WKWebView *)webView stopURLSchemeTask:(id<WKURLSchemeTask>)task {}
@end
