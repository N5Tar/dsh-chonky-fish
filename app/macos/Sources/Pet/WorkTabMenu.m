#import "WorkTabMenu.h"

// A native menu can cover WKWebView and Quick Look without detaching either.
@implementation WorkTabMenu {
    NSString *_choice;
}
- (void)selectItem:(NSMenuItem *)item { _choice = item.representedObject; }

+ (instancetype)menuFor:(NSDictionary *)body {
    WorkTabMenu *menu = [[self alloc] initWithTitle:@""];
    menu.autoenablesItems = NO;
    NSDictionary *titles = @{@"browser":@"浏览器", @"terminal":@"终端", @"files":@"文件",
        @"keep":@"保持打开", @"copy":@"复制路径", @"duplicate":@"复制标签页", @"rename":@"重命名",
        @"close":@"关闭", @"selected":@"关闭选中的标签页", @"others":@"关闭其他标签页",
        @"right":@"关闭右侧标签页", @"all":@"全部关闭"};
    NSDictionary *icons = @{@"browser":@"globe", @"terminal":@"terminal", @"files":@"doc.on.doc"};
    NSArray *items = body[@"items"], *disabled = body[@"disabled"];
    if (![items isKindOfClass:NSArray.class] || ![disabled isKindOfClass:NSArray.class]) return menu;
    for (NSString *name in items) {
        if (![name isKindOfClass:NSString.class] || !titles[name]) continue;
        if (menu.numberOfItems && [@[@"close", @"selected"] containsObject:name]) [menu addItem:NSMenuItem.separatorItem];
        NSString *icon = icons[name];
        NSMenuItem *item = [menu addItemWithTitle:titles[name] action:@selector(selectItem:)
                                     keyEquivalent:icon ? [name substringToIndex:1] : @""];
        item.target = menu;
        item.keyEquivalentModifierMask = 0;
        item.representedObject = name;
        item.enabled = ![disabled containsObject:name];
        if (icon) item.image = [NSImage imageWithSystemSymbolName:icon accessibilityDescription:nil];
    }
    return menu;
}

- (NSString *)choose:(NSDictionary *)body inView:(WKWebView *)web {
    if (!self.numberOfItems || ![body[@"x"] isKindOfClass:NSNumber.class] || ![body[@"y"] isKindOfClass:NSNumber.class]) return @"";
    NSPoint point = NSMakePoint([body[@"x"] doubleValue], [body[@"y"] doubleValue]);
    if (!web.flipped) point.y = web.bounds.size.height - point.y;
    if (!NSPointInRect(point, web.bounds)) return @"";
    [self popUpMenuPositioningItem:nil atLocation:point inView:web];
    if ([_choice isEqual:@"copy"] && [body[@"path"] isKindOfClass:NSString.class]) {
        [NSPasteboard.generalPasteboard clearContents];
        [NSPasteboard.generalPasteboard setString:body[@"path"] forType:NSPasteboardTypeString];
    }
    return _choice ?: @"";
}
@end
