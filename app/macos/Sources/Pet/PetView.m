#import "PetView.h"
#import "PetTheme.h"
#import <JavaScriptCore/JavaScriptCore.h>

extern void PetOpenMenu(NSView *view);
extern NSRect PetFrame(NSRect visible, BOOL hidden);

@implementation PetView {
    JSContext *_context;
    JSValue *_player;
    NSArray<NSImage *> *_frames;
    NSSize _imageSize;
    NSInteger _frameIndex;
    dispatch_source_t _playback;
    NSTimer *_pointer;
    BOOL _hidden;
    BOOL _motionPaused;
    BOOL _stopped;
    BOOL _dragging;
    BOOL _dragged;
    NSPoint _pressScreen;
    NSPoint _pressOrigin;
    NSButton *_hideButton;
    NSButton *_chatButton;
}

- (instancetype)initWithFrame:(NSRect)frame root:(NSURL *)root {
    self = [super initWithFrame:frame];
    if (!self) return nil;
    NSDictionary *manifest = [NSJSONSerialization JSONObjectWithData:[NSData dataWithContentsOfURL:[root URLByAppendingPathComponent:@"manifest.json"]] options:0 error:nil];
    _imageSize = NSMakeSize([manifest[@"width"] doubleValue], [manifest[@"height"] doubleValue]);
    NSMutableArray *images = [NSMutableArray array];
    for (NSDictionary *entry in manifest[@"frames"]) {
        [images addObject:[[NSImage alloc] initWithContentsOfURL:[root URLByAppendingPathComponent:entry[@"file"]]]];
    }
    _frames = images;
    _context = [[JSContext alloc] init];
    [_context evaluateScript:[NSString stringWithContentsOfURL:[[root URLByDeletingLastPathComponent] URLByAppendingPathComponent:@"avatar-player.js"] encoding:NSUTF8StringEncoding error:nil]];
    NSString *asset = [[NSString alloc] initWithData:[NSJSONSerialization dataWithJSONObject:manifest options:0 error:nil] encoding:NSUTF8StringEncoding];
    _player = [_context evaluateScript:[NSString stringWithFormat:@"ChonkyFishAvatar.createAvatarPlayer({ asset: %@ })", asset]];
    self.wantsLayer = YES;
    self.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    self.layer.backgroundColor = NSColor.clearColor.CGColor;
    _hideButton = [NSButton buttonWithTitle:@"×" target:self action:@selector(toggleHidden:)];
    _hideButton.bordered = NO;
    _hideButton.bezelStyle = NSBezelStyleCircular;
    _hideButton.font = [NSFont systemFontOfSize:14];
    [self addSubview:_hideButton];

    _motionPaused = YES;
    _pointer = [NSTimer scheduledTimerWithTimeInterval:1.0 / 30.0 target:self selector:@selector(trackPointer) userInfo:nil repeats:YES];
    [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(resumeIfAllowed) name:NSWindowDidChangeOcclusionStateNotification object:nil];
    return self;
}

- (void)setOnQuickChatTap:(void (^)(void))handler {
    _onQuickChatTap = [handler copy];
    if (!handler) {
        [_chatButton removeFromSuperview];
        _chatButton = nil;
        return;
    }
    if (_chatButton) return;
    _chatButton = [NSButton buttonWithTitle:@"" target:self action:@selector(openQuickChat:)];
    _chatButton.bordered = NO;
    _chatButton.bezelStyle = NSBezelStyleCircular;
    _chatButton.imagePosition = NSImageOnly;
    _chatButton.wantsLayer = YES;
    _chatButton.layer.cornerRadius = 12.0;
    _chatButton.layer.backgroundColor = [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:0.86].CGColor;
    _chatButton.layer.borderWidth = 1.0;
    _chatButton.layer.borderColor = [PetAccentBlue() colorWithAlphaComponent:0.24].CGColor;
    NSImage *chatIcon = [NSImage imageWithSystemSymbolName:@"bubble.left.fill" accessibilityDescription:@"快速对话"];
    NSImageSymbolConfiguration *chatCfg = [NSImageSymbolConfiguration configurationWithPointSize:11 weight:NSFontWeightSemibold];
    _chatButton.image = [chatIcon imageWithSymbolConfiguration:chatCfg];
    _chatButton.contentTintColor = PetAccentBlue();
    _chatButton.toolTip = @"和大肥鱼快速交流";
    [self addSubview:_chatButton];
    [self layoutButton];
}

- (void)shutdown {
    _stopped = YES;
    [_pointer invalidate];
    _pointer = nil;
    if (_playback) dispatch_source_cancel(_playback);
    _playback = nil;
    [[NSNotificationCenter defaultCenter] removeObserver:self];
    self.onQuickChatTap = nil;
    self.onAnchorChanged = nil;
}

- (void)drawRect:(NSRect)dirtyRect {
    if (_hidden || _frameIndex < 0 || _frameIndex >= (NSInteger)_frames.count) return;
    [_frames[_frameIndex] drawInRect:[self fittedRect] fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:1];
}

- (void)resumeIfAllowed {
    if (_stopped) return;
    BOOL reduced = NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
    BOOL visible = self.window == nil || (self.window.occlusionState & NSWindowOcclusionStateVisible) != 0;
    BOOL allow = !_hidden && !reduced && visible;
    if (!allow) {
        if (!_motionPaused) {
            _motionPaused = YES;
            [self arm:[self call:@"pause" time:[self now]]];
        }
        return;
    }
    if (!_motionPaused) return;
    _motionPaused = NO;
    [self arm:[self call:@"resume" time:[self now]]];
}

- (void)showPet {
    if (!_hidden) {
        [self.window orderFrontRegardless];
        return;
    }
    [self setHidden:NO];
}

- (void)openQuickChat:(id)sender {
    (void)sender;
    if (self.onQuickChatTap) self.onQuickChatTap();
}

- (void)toggleHidden:(id)sender {
    [self setHidden:!_hidden];
}

- (void)setHidden:(BOOL)hidden {
    _hidden = hidden;
    _hideButton.title = hidden ? @"◉" : @"×";
    _chatButton.hidden = hidden;
    NSRect frame = self.window.frame;
    CGFloat side = hidden ? 30 : 144;
    [self.window setFrame:NSMakeRect(NSMaxX(frame) - side, NSMaxY(frame) - side, side, side) display:YES];
    [self layoutButton];
    self.window.ignoresMouseEvents = NO;
    [self.window orderFrontRegardless];
    [self resumeIfAllowed];
    if (self.onAnchorChanged) self.onAnchorChanged(self.window.frame, _hidden);
}

- (void)setFrameSize:(NSSize)newSize {
    [super setFrameSize:newSize];
    [self layoutButton];
}

- (void)viewDidMoveToWindow {
    [super viewDidMoveToWindow];
    [self layoutButton];
    [self resumeIfAllowed];
    if (self.window && self.onAnchorChanged) self.onAnchorChanged(self.window.frame, _hidden);
}

- (void)resizeWithOldSuperviewSize:(NSSize)oldSize {
    [super resizeWithOldSuperviewSize:oldSize];
    [self layoutButton];
}

- (void)mouseDown:(NSEvent *)event {
    _dragging = YES;
    _dragged = NO;
    _pressScreen = NSEvent.mouseLocation;
    _pressOrigin = self.window.frame.origin;
    self.window.ignoresMouseEvents = NO;
}

- (void)mouseDragged:(NSEvent *)event {
    if (!_dragging || !self.window) return;
    NSPoint now = NSEvent.mouseLocation;
    CGFloat dx = now.x - _pressScreen.x, dy = now.y - _pressScreen.y;
    if (hypot(dx, dy) >= 3) _dragged = YES;
    [self.window setFrameOrigin:[self clampedOrigin:NSMakePoint(_pressOrigin.x + dx, _pressOrigin.y + dy)]];
    if (self.onAnchorChanged) self.onAnchorChanged(self.window.frame, _hidden);
}

- (void)mouseUp:(NSEvent *)event {
    BOOL dragged = _dragged;
    _dragging = NO;
    _dragged = NO;
    if (!dragged) PetOpenMenu(self);
    [self trackPointer];
}

- (NSPoint)clampedOrigin:(NSPoint)origin {
    NSRect frame = self.window.frame;
    frame.origin = origin;
    NSRect all = NSZeroRect;
    for (NSScreen *screen in NSScreen.screens) all = NSUnionRect(all, screen.frame);
    if (NSIsEmptyRect(all)) return origin;
    if (NSMaxX(frame) < NSMinX(all) + 32) origin.x = NSMinX(all) + 32 - frame.size.width;
    if (NSMinX(frame) > NSMaxX(all) - 32) origin.x = NSMaxX(all) - 32;
    if (NSMaxY(frame) < NSMinY(all) + 32) origin.y = NSMinY(all) + 32 - frame.size.height;
    if (NSMinY(frame) > NSMaxY(all) - 32) origin.y = NSMaxY(all) - 32;
    return origin;
}

- (void)rightMouseDown:(NSEvent *)event { PetOpenMenu(self); }

- (void)layoutButton {
    CGFloat side = _hidden ? NSWidth(self.bounds) : 26;
    _hideButton.frame = NSMakeRect(NSMaxX(self.bounds) - side, NSMaxY(self.bounds) - side, side, side);
    _chatButton.frame = NSMakeRect(4, NSMaxY(self.bounds) - 28, 24, 24);
    _chatButton.hidden = _hidden;
}

- (NSRect)fittedRect {
    CGFloat scale = MIN(NSWidth(self.bounds) / _imageSize.width, NSHeight(self.bounds) / _imageSize.height);
    NSSize drawn = NSMakeSize(_imageSize.width * scale, _imageSize.height * scale);
    return NSMakeRect((NSWidth(self.bounds) - drawn.width) / 2, (NSHeight(self.bounds) - drawn.height) / 2, drawn.width, drawn.height);
}

- (void)trackPointer {
    if (!self.window) return;
    if (_dragging || _hidden) { self.window.ignoresMouseEvents = NO; return; }
    NSPoint mouse = [self convertPoint:[self.window convertPointFromScreen:NSEvent.mouseLocation] fromView:nil];
    BOOL insideButton = NSPointInRect(mouse, _hideButton.frame);
    BOOL insideChat = _chatButton && !_hidden && NSPointInRect(mouse, _chatButton.frame);
    BOOL onFish = !_hidden && [self opaqueAt:mouse];
    self.window.ignoresMouseEvents = !(insideButton || insideChat || onFish);
}

- (BOOL)opaqueAt:(NSPoint)point {
    NSRect fitted = [self fittedRect];
    if (!NSPointInRect(point, fitted) || _frameIndex < 0 || _frameIndex >= (NSInteger)_frames.count) return NO;
    NSImage *image = _frames[_frameIndex];
    NSBitmapImageRep *bitmap = nil;
    for (NSImageRep *rep in image.representations) if ([rep isKindOfClass:NSBitmapImageRep.class]) bitmap = (NSBitmapImageRep *)rep;
    if (!bitmap) bitmap = [NSBitmapImageRep imageRepWithData:image.TIFFRepresentation];
    if (!bitmap) return NO;
    CGFloat scale = NSWidth(fitted) / _imageSize.width;
    NSInteger px = (NSInteger)((point.x - NSMinX(fitted)) / scale);
    NSInteger py = (NSInteger)((NSMaxY(fitted) - point.y) / scale);
    if (px < 0 || py < 0 || px >= bitmap.pixelsWide || py >= bitmap.pixelsHigh) return NO;
    return [bitmap colorAtX:px y:py].alphaComponent > 16.0 / 255.0;
}

- (double)now { return NSDate.date.timeIntervalSince1970 * 1000; }

- (NSDictionary *)call:(NSString *)name time:(double)time {
    return [[_player invokeMethod:name withArguments:@[@(time)]] toDictionary] ?: @{};
}

- (void)arm:(NSDictionary *)view {
    if (_stopped) return;
    NSNumber *frame = view[@"frame"];
    if (frame) _frameIndex = frame.integerValue;
    self.needsDisplay = YES;
    if (_playback) dispatch_source_cancel(_playback);
    _playback = nil;
    NSNumber *due = view[@"dueAt"];
    if (![due isKindOfClass:NSNumber.class]) return;
    dispatch_source_t timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
    uint64_t delay = (uint64_t)(MAX(0, due.doubleValue - [self now]) * NSEC_PER_MSEC);
    dispatch_source_set_timer(timer, dispatch_time(DISPATCH_TIME_NOW, (int64_t)delay), DISPATCH_TIME_FOREVER, NSEC_PER_MSEC);
    __weak PetView *weakSelf = self;
    dispatch_source_set_event_handler(timer, ^{
        PetView *view = weakSelf;
        if (view) [view arm:[view call:@"tick" time:[view now]]];
    });
    dispatch_resume(timer);
    _playback = timer;
}

@end

PetView *PetViewCreate(NSRect frame, NSURL *root) {
    return [[PetView alloc] initWithFrame:frame root:root];
}
