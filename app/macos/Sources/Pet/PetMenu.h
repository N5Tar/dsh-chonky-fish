#import <Cocoa/Cocoa.h>

NS_ASSUME_NONNULL_BEGIN

NSWindow *PetPanelWindow(void);
void PetShowPanelPage(NSView *page, BOOL work);

void PetOpenMenu(NSView * _Nullable view);

void PetOpenPlugins(void);
void PetBringCompanionForward(void);
void PetClosePages(void);
void PetPluginResult(NSDictionary *result);

NS_ASSUME_NONNULL_END
