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

// Drive WebKit's selection, including blur of the composer and a real mouseup.
// No synthetic DOM selection, visible window or animation-frame shim.
static BOOL checkCitationDrag(WKWebView *web, NSArray *origin) {
    NSPoint start = NSMakePoint([origin[0] doubleValue], web.bounds.size.height - [origin[1] doubleValue]);
    NSPoint end = origin.count == 4
        ? NSMakePoint([origin[2] doubleValue], web.bounds.size.height - [origin[3] doubleValue])
        : NSMakePoint(start.x + 150, start.y);
    for (int i = 0; i <= 11; i++) {
        NSEventType type = i == 0 ? NSEventTypeLeftMouseDown : i == 11 ? NSEventTypeLeftMouseUp : NSEventTypeLeftMouseDragged;
        CGFloat fraction = MIN(10, i) / 10.0;
        NSPoint location = NSMakePoint(start.x + (end.x-start.x)*fraction, start.y + (end.y-start.y)*fraction);
        NSEvent *event = [NSEvent mouseEventWithType:type location:location
            modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:web.window.windowNumber
            context:nil eventNumber:i+1 clickCount:1 pressure:i == 11 ? 0 : 1];
        if (i == 0) [web mouseDown:event];
        else if (i == 11) [web mouseUp:event];
        else [web mouseDragged:event];
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.025]];
    }
    __block BOOL done = NO, passed = NO;
    __block NSPoint point;
    [web evaluateJavaScript:@"(() => {const button=document.getElementById('citeSelection');"
        "const r=button.getBoundingClientRect(), text=String(getSelection());"
        "if (!text.includes('测试回答') || !button.contains(document.elementFromPoint(r.left+6,r.top+6))) return null;"
        "window.draggedText=text;return [r.left+r.width/2,r.top+r.height/2]})()"
        completionHandler:^(NSArray *result, NSError *error) {
        passed = [result isKindOfClass:NSArray.class] && result.count == 2;
        if (passed) point = NSMakePoint([result[0] doubleValue], web.bounds.size.height - [result[1] doubleValue]);
        else NSLog(@"Native drag did not show a quotation button: %@", error);
        done = YES;
    }];
    if (!waitUntil(^BOOL { return done; }) || !passed) return NO;
    for (int i = 0; i < 2; i++) {
        NSEventType type = i ? NSEventTypeLeftMouseUp : NSEventTypeLeftMouseDown;
        NSEvent *event = [NSEvent mouseEventWithType:type location:point
            modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:web.window.windowNumber
            context:nil eventNumber:i+13 clickCount:1 pressure:i ? 0 : 1];
        if (i) [web mouseUp:event];
        else [web mouseDown:event];
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.025]];
    }
    done = passed = NO;
    [web evaluateJavaScript:@"!document.getElementById('citationComment').hidden && "
        "document.querySelector('.citation-chip .citation-source')?.dataset.linkTooltip === window.draggedText && "
        "(!window.expectedDragEnd || window.draggedText.endsWith(window.expectedDragEnd))"
        completionHandler:^(id result, NSError *error) {
        passed = [result isEqual:@YES];
        if (!passed) NSLog(@"Native drag did not create a citation: %@", error);
        done = YES;
    }];
    return waitUntil(^BOOL { return done; }) && passed;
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
    __attribute__((objc_precise_lifetime)) NSWindow *host = nil;
    if ([testScript containsString:@"citationDrag"]) {
        host = [[NSWindow alloc] initWithContentRect:web.frame styleMask:NSWindowStyleMaskTitled
            backing:NSBackingStoreBuffered defer:NO];
        host.contentView = web;
    }
    web.navigationDelegate = delegate;
    [web loadFileURL:page allowingReadAccessToURL:page];
    if (!waitUntil(^BOOL { return !web.loading && web.URL != nil; })) return NO;
    __block BOOL done = NO, passed = NO;
    __block NSString *expectedSelection;
    __block NSArray *citationDrag;
    [web callAsyncJavaScript:[@"return " stringByAppendingString:testScript] arguments:@{}
        inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:^(id result, NSError *error) {
        if (error) NSLog(@"WKWebView %@: %@", NSStringFromSize(size), error);
        done = YES;
        if ([result isKindOfClass:NSDictionary.class]) {
            expectedSelection = result[@"expectedSelection"];
            citationDrag = result[@"citationDrag"];
        }
        passed = [result isEqual:@YES] || expectedSelection.length > 0 || citationDrag.count == 2 || citationDrag.count == 4;
    }];
    if (!waitUntil(^BOOL { return done; }) || !passed) return NO;
    if (citationDrag && !checkCitationDrag(web, citationDrag)) return NO;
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
