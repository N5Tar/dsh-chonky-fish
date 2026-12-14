#import "PetQuickInputView.h"
#import "PetTheme.h"

@implementation PetQuickInputPanel

+ (instancetype)createQuickInputPanel {
    PetQuickInputPanel *panel = [[PetQuickInputPanel alloc] initWithContentRect:NSMakeRect(0, 0, kPetInputWidth, kPetInputHeight)
                                                                     styleMask:NSWindowStyleMaskBorderless
                                                                       backing:NSBackingStoreBuffered
                                                                         defer:NO];
    panel.floatingPanel = YES;
    panel.level = NSFloatingWindowLevel + 1;
    panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorStationary | NSWindowCollectionBehaviorFullScreenAuxiliary;
    panel.opaque = NO;
    panel.backgroundColor = NSColor.clearColor;
    panel.hasShadow = YES;
    panel.hidesOnDeactivate = NO;
    return panel;
}

- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)canBecomeMainWindow { return NO; }

@end

@interface PetQuickInputView () <NSTextFieldDelegate>
@end

@implementation PetQuickInputView {
    NSVisualEffectView *_effectView;
    NSTextField *_inputField;
    NSButton *_actionButton;
    BOOL _running;
}

- (instancetype)initWithFrame:(NSRect)frameRect {
    self = [super initWithFrame:frameRect];
    if (!self) return nil;
    self.wantsLayer = YES;
    self.layer.cornerRadius = kPetBubbleCornerRadius;
    self.layer.masksToBounds = YES;
    self.layer.borderWidth = 1.0;

    _effectView = [[NSVisualEffectView alloc] initWithFrame:self.bounds];
    _effectView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    _effectView.material = NSVisualEffectMaterialPopover;
    _effectView.blendingMode = NSVisualEffectBlendingModeBehindWindow;
    _effectView.state = NSVisualEffectStateActive;
    [self addSubview:_effectView];

    _inputField = [[NSTextField alloc] initWithFrame:NSZeroRect];
    _inputField.bordered = NO;
    _inputField.drawsBackground = NO;
    _inputField.focusRingType = NSFocusRingTypeNone;
    _inputField.font = [NSFont systemFontOfSize:13 weight:NSFontWeightRegular];
    _inputField.textColor = NSColor.labelColor;
    _inputField.placeholderString = @"跟鱼鱼说点什么…";
    _inputField.lineBreakMode = NSLineBreakByTruncatingTail;
    _inputField.usesSingleLineMode = YES;
    _inputField.delegate = self;
    [self addSubview:_inputField];

    _actionButton = [NSButton buttonWithTitle:@"" target:self action:@selector(handleAction:)];
    _actionButton.bordered = NO;
    _actionButton.bezelStyle = NSBezelStyleCircular;
    _actionButton.imagePosition = NSImageOnly;
    [self addSubview:_actionButton];

    [self syncActionButton];
    [self syncBorderColor];
    return self;
}

- (NSTextField *)inputField {
    return _inputField;
}

- (void)layout {
    [super layout];
    CGFloat w = CGRectGetWidth(self.bounds);
    CGFloat h = CGRectGetHeight(self.bounds);
    CGFloat btnSize = 26.0;
    _actionButton.frame = NSMakeRect(w - 8.0 - btnSize, (h - btnSize) * 0.5, btnSize, btnSize);
    CGFloat fieldH = 20.0;
    _inputField.frame = NSMakeRect(13.0, (h - fieldH) * 0.5, NSMinX(_actionButton.frame) - 18.0, fieldH);
}

- (void)syncBorderColor {
    BOOL isDark = PetIsDarkAppearance(self.effectiveAppearance);
    self.layer.borderColor = isDark
        ? [NSColor colorWithSRGBRed:0.25 green:0.56 blue:0.96 alpha:0.42].CGColor
        : [NSColor colorWithSRGBRed:0.039 green:0.400 blue:0.839 alpha:0.28].CGColor;
}

- (void)viewDidChangeEffectiveAppearance {
    [super viewDidChangeEffectiveAppearance];
    [self syncBorderColor];
}

- (void)setRunning:(BOOL)running {
    _running = running;
    [self syncActionButton];
}

- (void)clearInput {
    _inputField.stringValue = @"";
    [self syncActionButton];
}

- (BOOL)hasNonEmptyText {
    return [[_inputField.stringValue stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] length] > 0;
}

- (void)syncActionButton {
    BOOL showStop = _running && ![self hasNonEmptyText];
    NSString *symbolName = showStop ? @"stop.circle.fill" : @"arrow.up.circle.fill";
    NSImage *img = [NSImage imageWithSystemSymbolName:symbolName accessibilityDescription:(showStop ? @"停止" : @"发送")];
    NSImageSymbolConfiguration *cfg = [NSImageSymbolConfiguration configurationWithPointSize:20 weight:NSFontWeightMedium];
    _actionButton.image = [img imageWithSymbolConfiguration:cfg];
    _actionButton.contentTintColor = showStop ? PetErrorRed() : ([self hasNonEmptyText] ? PetAccentBlue() : NSColor.tertiaryLabelColor);
    _actionButton.toolTip = showStop ? @"停止当前回复" : @"发送 (Enter)";
}

- (void)handleAction:(id)sender {
    (void)sender;
    if (_running && ![self hasNonEmptyText]) {
        if (self.onStop) self.onStop();
        return;
    }
    [self submitCurrentText];
}

- (void)submitCurrentText {
    NSString *text = [_inputField.stringValue stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if (text.length == 0) return;
    if (self.onSubmit) self.onSubmit(text);
}

- (void)controlTextDidChange:(NSNotification *)obj {
    (void)obj;
    [self syncActionButton];
}

- (BOOL)control:(NSControl *)control textView:(NSTextView *)textView doCommandBySelector:(SEL)commandSelector {
    (void)control;
    if (commandSelector == @selector(insertNewline:)) {
        if ([textView hasMarkedText]) return NO;
        [self submitCurrentText];
        return YES;
    }
    if (commandSelector == @selector(cancelOperation:)) {
        if (self.onEscape) self.onEscape();
        return YES;
    }
    return NO;
}

@end
