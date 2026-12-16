#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import "WorkVisualStore.h"

@interface TestNavigation : NSObject <WKNavigationDelegate>
@property(nonatomic, strong) WorkVisualStore *visuals;
@end
@implementation TestNavigation
- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action
        decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    BOOL allowed = (action.targetFrame.isMainFrame && action.request.URL.isFileURL) || [_visuals allowsFrame:action];
    decisionHandler(allowed ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
@end

static BOOL waitUntil(BOOL (^ready)(void)) {
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:5];
    while (!ready() && deadline.timeIntervalSinceNow > 0)
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
    return ready();
}

static BOOL test(NSURL *page, NSString *testScript, NSSize size) {
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    __attribute__((objc_precise_lifetime)) TestNavigation *delegate = [TestNavigation new];
    delegate.visuals = [[WorkVisualStore alloc] initWithDocument:page configuration:config];
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    NSString *bridge = @"window.calls = []; window.selections = []; window.initialWorkSelection = {projectId:'p', threadId:'a'};"
        "Object.defineProperty(window.webkit.messageHandlers, 'work', {value: {"
        "postMessage: m => (m.type === 'rememberSelection' ? window.selections : window.calls).push(m)}})";
    if ([testScript containsString:@"window.detailCalls"]) {
        bridge = [bridge stringByAppendingString:@";window.detailCalls=[];"
            "Object.defineProperty(window.webkit.messageHandlers,'workDetails',{value:{postMessage:async m=>{"
            "window.detailCalls.push(m);return {settings:{},editors:[{id:'cursor',label:'Cursor'},{id:'com.apple.Terminal',label:'终端'}]}"
            "}}})"];
    }
    if ([testScript containsString:@"window.workSpeechEvent"]) {
        bridge = [bridge stringByAppendingString:@"; window.voice=[];window.imported=[];"
            "Object.defineProperties(window.webkit.messageHandlers,{"
            "workDictation:{value:{postMessage:async m=>voice.push(m)}},"
            "workAttachments:{value:{postMessage:async m=>{"
            "if(m.action==='pick')return [{path:'/tmp/file.pdf',kind:'file'}];"
            "if(m.action==='import'){imported.push(m);return {path:'/tmp/'+m.name,kind:'file'}}"
            "if(m.action==='suggest')return m.trigger==='$'?[{label:'review',kind:'skill',path:'/review/SKILL.md'}]"
            ":[{label:'doc.md',kind:'file',path:m.root+'/doc.md'}];"
            "}}}})"];
    }
    [config.userContentController addUserScript:[[WKUserScript alloc] initWithSource:bridge
        injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
    WKWebView *web = [[WKWebView alloc] initWithFrame:(NSRect){NSZeroPoint, size} configuration:config];
    web.navigationDelegate = delegate;
    [web loadFileURL:page allowingReadAccessToURL:page];
    if (!waitUntil(^BOOL { return !web.loading && web.URL != nil; })) return NO;
    __block BOOL done = NO, passed = NO;
    __block NSString *expectedSelection;
    [web callAsyncJavaScript:[@"return " stringByAppendingString:testScript] arguments:@{}
        inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:^(id result, NSError *error) {
        if (error) NSLog(@"WKWebView %@: %@", NSStringFromSize(size), error);
        done = YES;
        if ([result isKindOfClass:NSDictionary.class]) expectedSelection = result[@"expectedSelection"];
        passed = [result isEqual:@YES] || expectedSelection.length > 0;
    }];
    if (!waitUntil(^BOOL { return done; }) || !passed) return NO;
    if (expectedSelection) {
        // Exercise WebKit's native text export without changing the user's clipboard.
        NSPasteboard *board = [NSPasteboard pasteboardWithUniqueName];
        id<NSServicesMenuRequestor> source = (id)web;
        // WebKit's Services implementation uses the legacy type to request plain text.
        BOOL copied = [source respondsToSelector:@selector(writeSelectionToPasteboard:types:)] &&
            [source writeSelectionToPasteboard:board types:@[@"NSStringPboardType"]] &&
            [[board stringForType:NSPasteboardTypeString] isEqual:expectedSelection];
        [board releaseGlobally];
        if (!copied) { NSLog(@"WKWebView did not copy the selected text"); return NO; }
    }
    NSLog(@"PASS work page %@", NSStringFromSize(size));
    return YES;
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        NSURL *page = [NSURL fileURLWithPath:@(argv[1])];
        NSString *tests = [NSString stringWithContentsOfFile:@(argv[2]) encoding:NSUTF8StringEncoding error:nil];
        if (([tests containsString:@"window.detailCalls"] || [tests containsString:@"#workUsage"]) && !test(page, tests, NSMakeSize(1500,920))) return 1;
        return (test(page, tests, NSMakeSize(1140, 780)) && test(page, tests, NSMakeSize(1041, 600)) &&
            test(page, tests, NSMakeSize(720, 490))) ? 0 : 1;
    }
}
