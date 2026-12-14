#import "PetSpeechBubbleView.h"
#import "PetTheme.h"
#import <QuartzCore/QuartzCore.h>

static CGPathRef CreateBubbleCGPath(CGRect bounds, CGFloat tailX, BOOL tailOnTop) {
    CGFloat w = CGRectGetWidth(bounds);
    CGFloat h = CGRectGetHeight(bounds);
    CGFloat r = kPetBubbleCornerRadius;
    CGFloat th = kPetBubbleTailHeight;
    CGFloat tw = kPetBubbleTailHalfWidth;

    CGFloat minY = tailOnTop ? 0.5 : th + 0.5;
    CGFloat maxY = tailOnTop ? h - th - 0.5 : h - 0.5;
    CGFloat minX = 0.5;
    CGFloat maxX = w - 0.5;

    CGFloat clampedTailX = MIN(MAX(tailX, minX + r + tw + 4.0), maxX - r - tw - 4.0);

    CGMutablePathRef path = CGPathCreateMutable();
    if (!tailOnTop) {
        CGPathMoveToPoint(path, NULL, minX + r, minY);
        CGPathAddLineToPoint(path, NULL, clampedTailX - tw, minY);
        CGPathAddQuadCurveToPoint(path, NULL, clampedTailX - 2.5, minY, clampedTailX, 1.0);
        CGPathAddQuadCurveToPoint(path, NULL, clampedTailX + 2.5, minY, clampedTailX + tw, minY);
        CGPathAddLineToPoint(path, NULL, maxX - r, minY);
        CGPathAddArcToPoint(path, NULL, maxX, minY, maxX, minY + r, r);
        CGPathAddLineToPoint(path, NULL, maxX, maxY - r);
        CGPathAddArcToPoint(path, NULL, maxX, maxY, maxX - r, maxY, r);
        CGPathAddLineToPoint(path, NULL, minX + r, maxY);
        CGPathAddArcToPoint(path, NULL, minX, maxY, minX, maxY - r, r);
        CGPathAddLineToPoint(path, NULL, minX, minY + r);
        CGPathAddArcToPoint(path, NULL, minX, minY, minX + r, minY, r);
    } else {
        CGPathMoveToPoint(path, NULL, minX + r, minY);
        CGPathAddLineToPoint(path, NULL, maxX - r, minY);
        CGPathAddArcToPoint(path, NULL, maxX, minY, maxX, minY + r, r);
        CGPathAddLineToPoint(path, NULL, maxX, maxY - r);
        CGPathAddArcToPoint(path, NULL, maxX, maxY, maxX - r, maxY, r);
        CGPathAddLineToPoint(path, NULL, clampedTailX + tw, maxY);
        CGPathAddQuadCurveToPoint(path, NULL, clampedTailX + 2.5, maxY, clampedTailX, h - 1.0);
        CGPathAddQuadCurveToPoint(path, NULL, clampedTailX - 2.5, maxY, clampedTailX - tw, maxY);
        CGPathAddLineToPoint(path, NULL, minX + r, maxY);
        CGPathAddArcToPoint(path, NULL, minX, maxY, minX, maxY - r, r);
        CGPathAddLineToPoint(path, NULL, minX, minY + r);
        CGPathAddArcToPoint(path, NULL, minX, minY, minX + r, minY, r);
    }
    CGPathCloseSubpath(path);
    return path;
}

static NSImage *CreateMaskImageForPath(CGPathRef path, NSSize size) {
    if (size.width <= 1 || size.height <= 1) return nil;
    NSImage *image = [[NSImage alloc] initWithSize:size];
    [image lockFocus];
    CGContextRef ctx = NSGraphicsContext.currentContext.CGContext;
    CGContextClearRect(ctx, CGRectMake(0, 0, size.width, size.height));
    CGContextSetFillColorWithColor(ctx, NSColor.blackColor.CGColor);
    CGContextAddPath(ctx, path);
    CGContextFillPath(ctx);
    [image unlockFocus];
    image.template = YES;
    return image;
}

@implementation PetBubblePanel

+ (instancetype)createBubblePanel {
    PetBubblePanel *panel = [[PetBubblePanel alloc] initWithContentRect:NSMakeRect(0, 0, kPetBubbleMaxWidth, 88)
                                                              styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                                                                backing:NSBackingStoreBuffered
                                                                  defer:NO];
    panel.floatingPanel = YES;
    panel.level = NSFloatingWindowLevel;
    panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorStationary | NSWindowCollectionBehaviorFullScreenAuxiliary;
    panel.opaque = NO;
    panel.backgroundColor = NSColor.clearColor;
    panel.hasShadow = YES;
    panel.hidesOnDeactivate = NO;
    return panel;
}

- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }

@end

@implementation PetSpeechBubbleView {
    NSVisualEffectView *_effectView;
    CAShapeLayer *_borderLayer;
    NSView *_dotView;
    NSTextField *_titleLabel;
    NSButton *_replyButton;
    NSButton *_closeButton;
    NSScrollView *_scrollView;
    NSTextView *_textView;
    NSTrackingArea *_trackingArea;

    BOOL _hasShapeCache;
    NSSize _lastShapeSize;
    CGFloat _lastShapeTailX;
    BOOL _lastShapeTailOnTop;
    BOOL _lastShapeDark;
    BOOL _pendingScrollToBottom;
    BOOL _hasPendingScroll;
}

- (instancetype)initWithFrame:(NSRect)frameRect {
    self = [super initWithFrame:frameRect];
    if (!self) return nil;
    self.wantsLayer = YES;
    self.layer.backgroundColor = NSColor.clearColor.CGColor;

    _effectView = [[NSVisualEffectView alloc] initWithFrame:self.bounds];
    _effectView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    _effectView.material = NSVisualEffectMaterialPopover;
    _effectView.blendingMode = NSVisualEffectBlendingModeBehindWindow;
    _effectView.state = NSVisualEffectStateActive;
    [self addSubview:_effectView];

    _borderLayer = [CAShapeLayer layer];
    _borderLayer.fillColor = NSColor.clearColor.CGColor;
    _borderLayer.lineWidth = 1.0;
    [self.layer addSublayer:_borderLayer];

    _dotView = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 7, 7)];
    _dotView.wantsLayer = YES;
    _dotView.layer.cornerRadius = 3.5;
    _dotView.layer.backgroundColor = PetSuccessGreen().CGColor;
    [self addSubview:_dotView];

    _titleLabel = [NSTextField labelWithString:@"大肥鱼"];
    _titleLabel.font = [NSFont systemFontOfSize:11 weight:NSFontWeightSemibold];
    _titleLabel.textColor = NSColor.secondaryLabelColor;
    _titleLabel.lineBreakMode = NSLineBreakByTruncatingTail;
    [self addSubview:_titleLabel];

    _replyButton = [NSButton buttonWithTitle:@"回复" target:self action:@selector(handleReply:)];
    _replyButton.bordered = NO;
    _replyButton.font = [NSFont systemFontOfSize:11 weight:NSFontWeightMedium];
    _replyButton.contentTintColor = PetAccentBlue();
    [self addSubview:_replyButton];

    _closeButton = [NSButton buttonWithTitle:@"×" target:self action:@selector(handleClose:)];
    _closeButton.bordered = NO;
    _closeButton.font = [NSFont systemFontOfSize:13 weight:NSFontWeightMedium];
    _closeButton.contentTintColor = NSColor.tertiaryLabelColor;
    [self addSubview:_closeButton];

    _scrollView = [[NSScrollView alloc] initWithFrame:NSZeroRect];
    _scrollView.drawsBackground = NO;
    _scrollView.borderType = NSNoBorder;
    _scrollView.hasVerticalScroller = YES;
    _scrollView.autohidesScrollers = YES;
    _scrollView.scrollerStyle = NSScrollerStyleOverlay;

    _textView = [[NSTextView alloc] initWithFrame:NSMakeRect(0, 0, kPetBubbleMaxWidth - kPetBubblePadX * 2, 24)];
    _textView.drawsBackground = NO;
    _textView.editable = NO;
    _textView.selectable = YES;
    _textView.textContainerInset = NSZeroSize;
    _textView.textContainer.lineFragmentPadding = 0;
    _textView.textContainer.widthTracksTextView = YES;
    _textView.verticallyResizable = YES;
    _textView.horizontallyResizable = NO;
    _textView.minSize = NSMakeSize(0, 20);
    _textView.maxSize = NSMakeSize(FLT_MAX, FLT_MAX);
    _scrollView.documentView = _textView;
    [self addSubview:_scrollView];

    _tailX = kPetBubbleMaxWidth * 0.65;
    _tailOnTop = NO;
    return self;
}

- (NSDictionary<NSAttributedStringKey, id> *)textAttributes {
    NSMutableParagraphStyle *para = [[NSMutableParagraphStyle alloc] init];
    para.lineSpacing = 3.5;
    para.lineBreakMode = NSLineBreakByWordWrapping;
    return @{
        NSFontAttributeName: [NSFont systemFontOfSize:13 weight:NSFontWeightRegular],
        NSForegroundColorAttributeName: NSColor.labelColor,
        NSParagraphStyleAttributeName: para,
    };
}

- (void)setWorkNotice:(BOOL)workNotice {
    _workNotice = workNotice;
    _replyButton.title = workNotice ? @"打开工作台" : @"回复";
    self.needsLayout = YES;
}

- (void)applyText:(NSString *)text
      statusTitle:(NSString *)statusTitle
         dotColor:(NSColor *)dotColor
   scrollToBottom:(BOOL)scrollToBottom {
    _titleLabel.stringValue = statusTitle ?: @"大肥鱼";
    _dotView.layer.backgroundColor = (dotColor ?: PetSuccessGreen()).CGColor;
    NSAttributedString *attr = [[NSAttributedString alloc] initWithString:(text ?: @"") attributes:[self textAttributes]];
    [_textView.textStorage setAttributedString:attr];
    _pendingScrollToBottom = scrollToBottom;
    _hasPendingScroll = YES;
    self.needsLayout = YES;
}

- (NSSize)preferredSizeForText:(NSString *)text {
    NSString *display = text.length > 0 ? text : @" ";
    NSDictionary *attrs = [self textAttributes];
    CGFloat maxInnerW = kPetBubbleMaxWidth - kPetBubblePadX * 2;

    NSRect singleLine = [display boundingRectWithSize:NSMakeSize(CGFLOAT_MAX, CGFLOAT_MAX)
                                              options:NSStringDrawingUsesLineFragmentOrigin
                                           attributes:attrs];
    CGFloat contentW = MIN(maxInnerW, MAX(kPetBubbleMinWidth - kPetBubblePadX * 2, ceil(singleLine.size.width) + 4.0));
    NSRect wrapped = [display boundingRectWithSize:NSMakeSize(contentW, CGFLOAT_MAX)
                                           options:NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingUsesFontLeading
                                        attributes:attrs];
    CGFloat textH = MIN(kPetBubbleMaxTextHeight, MAX(22.0, ceil(wrapped.size.height) + 4.0));
    CGFloat totalW = ceil(contentW + kPetBubblePadX * 2);
    CGFloat totalH = ceil(kPetBubbleTailHeight + kPetBubblePadTop + kPetBubbleHeaderHeight + 4.0 + textH + kPetBubblePadBottom);
    return NSMakeSize(totalW, totalH);
}

- (void)layout {
    [super layout];
    CGRect b = self.bounds;
    if (CGRectGetWidth(b) <= 2 || CGRectGetHeight(b) <= 2) return;

    CGFloat bodyBottom = _tailOnTop ? 0 : kPetBubbleTailHeight;
    CGFloat bodyTop = _tailOnTop ? CGRectGetHeight(b) - kPetBubbleTailHeight : CGRectGetHeight(b);

    CGFloat headerY = bodyTop - kPetBubblePadTop - kPetBubbleHeaderHeight;
    _dotView.frame = NSMakeRect(kPetBubblePadX, headerY + (kPetBubbleHeaderHeight - 7.0) * 0.5, 7.0, 7.0);
    _closeButton.frame = NSMakeRect(CGRectGetWidth(b) - kPetBubblePadX - 18.0, headerY + 1.0, 18.0, 20.0);
    CGFloat actionWidth = _workNotice ? 66.0 : 32.0;
    _replyButton.frame = NSMakeRect(NSMinX(_closeButton.frame) - actionWidth - 2.0, headerY + 1.0, actionWidth, 20.0);
    CGFloat titleX = NSMaxX(_dotView.frame) + 6.0;
    CGFloat titleW = MAX(40.0, NSMinX(_replyButton.frame) - titleX - 6.0);
    _titleLabel.frame = NSMakeRect(titleX, headerY + 3.0, titleW, 16.0);

    CGFloat scrollY = bodyBottom + kPetBubblePadBottom;
    CGFloat scrollH = MAX(18.0, headerY - 4.0 - scrollY);
    CGFloat scrollW = MAX(40.0, CGRectGetWidth(b) - kPetBubblePadX * 2);
    _scrollView.frame = NSMakeRect(kPetBubblePadX, scrollY, scrollW, scrollH);
    _textView.textContainer.containerSize = NSMakeSize(scrollW, FLT_MAX);
    [_textView.layoutManager ensureLayoutForTextContainer:_textView.textContainer];
    CGFloat usedH = ceil([_textView.layoutManager usedRectForTextContainer:_textView.textContainer].size.height) + 4.0;
    _textView.frame = NSMakeRect(0, 0, scrollW, MAX(scrollH, usedH));

    if (_hasPendingScroll) {
        _hasPendingScroll = NO;
        if (_pendingScrollToBottom) {
            [_textView scrollToEndOfDocument:nil];
        } else {
            [_textView scrollRangeToVisible:NSMakeRange(0, 0)];
        }
    }

    [self updateBubbleShapeIfNeeded];
}

- (void)updateBubbleShapeIfNeeded {
    CGRect b = self.bounds;
    if (CGRectGetWidth(b) <= 2 || CGRectGetHeight(b) <= 2) return;
    BOOL isDark = PetIsDarkAppearance(self.effectiveAppearance);
    CGFloat roundedTailX = round(_tailX * 2.0) * 0.5;
    if (_hasShapeCache &&
        NSEqualSizes(_lastShapeSize, b.size) &&
        fabs(_lastShapeTailX - roundedTailX) < 0.25 &&
        _lastShapeTailOnTop == _tailOnTop &&
        _lastShapeDark == isDark) {
        return;
    }

    _hasShapeCache = YES;
    _lastShapeSize = b.size;
    _lastShapeTailX = roundedTailX;
    _lastShapeTailOnTop = _tailOnTop;
    _lastShapeDark = isDark;

    CGPathRef path = CreateBubbleCGPath(b, roundedTailX, _tailOnTop);
    _effectView.maskImage = CreateMaskImageForPath(path, b.size);
    _borderLayer.frame = b;
    _borderLayer.path = path;
    _borderLayer.strokeColor = isDark
        ? [NSColor colorWithWhite:1.0 alpha:0.16].CGColor
        : [NSColor colorWithSRGBRed:0.078 green:0.149 blue:0.247 alpha:0.13].CGColor;
    CGPathRelease(path);
}

- (void)viewDidChangeEffectiveAppearance {
    [super viewDidChangeEffectiveAppearance];
    [self updateBubbleShapeIfNeeded];
}

- (void)updateTrackingAreas {
    [super updateTrackingAreas];
    if (_trackingArea) [self removeTrackingArea:_trackingArea];
    _trackingArea = [[NSTrackingArea alloc] initWithRect:self.bounds
                                                 options:NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways | NSTrackingInVisibleRect
                                                   owner:self
                                                userInfo:nil];
    [self addTrackingArea:_trackingArea];
}

- (void)mouseEntered:(NSEvent *)event {
    (void)event;
    if (self.onHoverChange) self.onHoverChange(YES);
}

- (void)mouseExited:(NSEvent *)event {
    (void)event;
    if (self.onHoverChange) self.onHoverChange(NO);
}

- (void)handleReply:(id)sender {
    (void)sender;
    if (self.onReplyTap) self.onReplyTap();
}

- (void)handleClose:(id)sender {
    (void)sender;
    if (self.onCloseTap) self.onCloseTap();
}

@end
