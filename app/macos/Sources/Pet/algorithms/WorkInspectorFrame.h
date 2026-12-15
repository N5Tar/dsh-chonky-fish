#import <WebKit/WebKit.h>
#import <math.h>
#import "PetBuildConfig.h"

// Convert DOM client coordinates to AppKit points. Don't let a stale resize
// update or a fabricated viewport place a site over the workbench's toolbar.
static inline NSRect WorkInspectorFrame(NSDictionary *message, WKWebView *parent) {
    for (NSString *key in @[@"x", @"y", @"width", @"height", @"viewportWidth", @"viewportHeight"]) {
        NSNumber *value = message[key];
        if (![value isKindOfClass:NSNumber.class] || value == (__bridge id)kCFBooleanTrue ||
            value == (__bridge id)kCFBooleanFalse || !isfinite(value.doubleValue)) return NSZeroRect;
    }
    CGFloat x = [message[@"x"] doubleValue], y = [message[@"y"] doubleValue];
    CGFloat w = [message[@"width"] doubleValue], h = [message[@"height"] doubleValue];
    CGFloat vw = [message[@"viewportWidth"] doubleValue], vh = [message[@"viewportHeight"] doubleValue];
    NSRect bounds = parent.bounds;
    if (vw <= 0 || vh <= 0 || fabs(vw * parent.pageZoom - NSWidth(bounds)) > 1 ||
        fabs(vh * parent.pageZoom - NSHeight(bounds)) > 1 || w < 1 || h < 1 ||
        x < (vw > 1040 ? 210 : 0) || y < CHONKYFISH_WORK_INSPECTOR_TOOLBAR_HEIGHT ||
        x + w > vw + 1 || y + h > vh + 1) return NSZeroRect;
    CGFloat sx = NSWidth(bounds) / vw, sy = NSHeight(bounds) / vh;
    NSRect frame = NSMakeRect(NSMinX(bounds) + x * sx,
        NSMinY(bounds) + (parent.isFlipped ? y : vh - y - h) * sy, w * sx, h * sy);
    return NSIntersectionRect(frame, bounds);
}
