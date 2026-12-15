#import <Cocoa/Cocoa.h>

// Equivalent to T3's resolveBrowserViewportLayout. The guest keeps its CSS
// size. Only the surface containing it is scaled, uniformly on both axes.
static inline NSRect WorkBrowserFit(NSRect slot, NSSize source) {
    CGFloat scale = MIN(1, MIN(NSWidth(slot) / source.width, NSHeight(slot) / source.height));
    CGFloat w = source.width * scale, h = source.height * scale;
    return NSMakeRect(NSMidX(slot) - w / 2, NSMidY(slot) - h / 2, w, h);
}

// T3's previewMiniPlayerLayout fits a 320pt box, preserving the source's
// aspect. Use the lower trailing corner of the feed for the initial anchor.
// Coordinates are local to the canvas, positive down. Never persist a clamp
// caused by a temporary change in composer or sidebar size.
typedef NS_OPTIONS(NSUInteger, WorkMiniEdge) {
    WorkMiniLeft = 1, WorkMiniRight = 2, WorkMiniTop = 4, WorkMiniBottom = 8,
};

static inline NSRect WorkMiniFit(NSSize canvas, NSSize source, NSRect preferred) {
    const CGFloat gap = MIN(12, MIN(canvas.width, canvas.height) / 4);
    CGFloat aspect = source.width / source.height;
    CGFloat target = NSIsEmptyRect(preferred) ? MIN(320, 320 * aspect) : preferred.size.width;
    CGFloat width = MIN(MAX(target, 150 * aspect), MIN(canvas.width - gap * 2, (canvas.height - gap * 2) * aspect));
    CGFloat height = MAX(1, round(width / aspect));
    width = MAX(1, round(width));
    NSPoint end = NSMakePoint(canvas.width - gap - width, canvas.height - gap - height);
    NSPoint anchor = NSIsEmptyRect(preferred) ? end : preferred.origin;
    return NSMakeRect(MIN(end.x, MAX(gap, anchor.x)), MIN(end.y, MAX(gap, anchor.y)), width, height);
}

static inline NSRect WorkMiniDrag(NSRect start, WorkMiniEdge edge, NSPoint delta) {
    if (!edge) return NSOffsetRect(start, delta.x, delta.y);
    CGFloat aspect = NSWidth(start) / NSHeight(start);
    CGFloat dw = (edge & WorkMiniLeft) ? -delta.x : (edge & WorkMiniRight) ? delta.x : 0;
    CGFloat dh = (edge & WorkMiniTop) ? -delta.y : (edge & WorkMiniBottom) ? delta.y : 0;
    CGFloat change = MAX(150 * aspect - NSWidth(start), fabs(dw) > fabs(dh * aspect) ? dw : dh * aspect);
    return NSMakeRect(NSMinX(start) - ((edge & WorkMiniLeft) ? change : 0),
                      NSMinY(start) - ((edge & WorkMiniTop) ? change / aspect : 0),
                      NSWidth(start) + change, NSHeight(start) + change / aspect);
}
